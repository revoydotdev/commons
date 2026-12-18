# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import commons_install as pi

GIB = 1024 ** 3
REAL_ISDIR = os.path.isdir


def fake_plan(pacman, containers=()):
    return SimpleNamespace(pacman=list(pacman), containers=list(containers), units=[],
                           files_to_render=[], secrets_to_generate=[], capability_providers={},
                           first_admin={}, warnings=[], external_services=[])


def selection(services=("tables",)):
    return pi.build_selection(services=list(services), domain="example.org",
                              hostname="node1", admin_email="a@example.org", timezone="UTC")


def config_for(plan, fs="ext4", **kw):
    return pi.build_archinstall_config(
        device_path="/dev/vda", size_bytes=64 * GIB, hostname="node1", timezone="UTC",
        plan=plan, selection=selection(), fs=fs, **kw)


PLAN_A = fake_plan(["postgresql", "nginx", "nodejs"])
PLAN_B = fake_plan(["postgresql", "nginx"], containers=[{"image": "x/y", "pin": "sha256:0"}])


class ConfigGeneration(unittest.TestCase):
    def test_minimal_profile_no_desktop_audio_bluetooth(self):
        for plan in (PLAN_A, PLAN_B):
            cfg = config_for(plan)
            self.assertEqual(cfg["profile_config"], {"profile": {"main": "Minimal", "details": []}})
            for key in ("app_config", "audio_config", "gfx_driver", "greeter"):
                self.assertNotIn(key, cfg)
            self.assertNotIn("greeter", cfg["profile_config"])
            blob = json.dumps(cfg).lower()
            for word in ("xorg", "pipewire", "pulseaudio", "bluez", "gnome", "plasma", "networkmanager"):
                self.assertNotIn(word, blob)

    def test_docker_only_when_containers(self):
        a, b = config_for(PLAN_A), config_for(PLAN_B)
        self.assertNotIn("docker", a["packages"])
        self.assertNotIn("docker.service", a["services"])
        self.assertIn("docker", b["packages"])
        self.assertIn("docker.service", b["services"])
        self.assertNotIn("docker.service", "".join(a["custom_commands"]))
        self.assertIn("After=network-online.target docker.service postgresql.service",
                      "".join(b["custom_commands"]))

    def test_packages_are_base_plus_plan(self):
        cfg = config_for(PLAN_A)
        self.assertEqual(cfg["packages"], ["openssh", "python", "sudo", "postgresql", "nginx", "nodejs"])
        self.assertEqual(len(cfg["packages"]), len(set(cfg["packages"])))

    def test_desktop_package_from_plan_is_refused(self):
        for bad in ("xorg-server", "pipewire", "bluez", "gnome-shell", "networkmanager"):
            with self.assertRaises(ValueError):
                config_for(fake_plan([bad]))

    def test_services_and_network(self):
        cfg = config_for(PLAN_A)
        self.assertIn("sshd.service", cfg["services"])
        self.assertEqual(cfg["network_config"]["type"], "manual")  # systemd-networkd
        self.assertTrue(cfg["network_config"]["nics"][0]["dhcp"])
        self.assertEqual(cfg["bootloader_config"]["bootloader"], "Systemd-boot")

    def test_disk_layout_ext4_and_btrfs(self):
        for fs in ("ext4", "btrfs"):
            disk = config_for(PLAN_A, fs=fs)["disk_config"]
            mod = disk["device_modifications"][0]
            self.assertEqual(mod["device"], "/dev/vda")
            self.assertTrue(mod["wipe"])
            boot, root = mod["partitions"]
            self.assertEqual((boot["mountpoint"], boot["fs_type"]), ("/boot", "fat32"))
            self.assertIn("esp", boot["flags"])
            self.assertEqual(root["fs_type"], fs)
            end_mib = root["start"]["value"] + root["size"]["value"]
            self.assertEqual(end_mib, 64 * 1024 - 1)  # leaves 1 MiB for backup GPT
            if fs == "btrfs":
                self.assertIsNone(root["mountpoint"])
                self.assertEqual(root["btrfs"][0], {"name": "@", "mountpoint": "/"})
            else:
                self.assertEqual(root["mountpoint"], "/")
        with self.assertRaises(ValueError):
            pi.build_disk_config("/dev/vda", 4 * GIB)
        with self.assertRaises(ValueError):
            pi.build_disk_config("/dev/vda", 64 * GIB, "zfs")

    def test_custom_commands_are_valid_bash(self):
        cfg = config_for(PLAN_B, ssh_key="ssh-ed25519 AAAA test")
        self.assertGreaterEqual(len(cfg["custom_commands"]), 4)
        for cmd in cfg["custom_commands"]:
            r = subprocess.run(["bash", "-n"], input=cmd, text=True, capture_output=True)
            self.assertEqual(r.returncode, 0, r.stderr)
        with self.assertRaises(ValueError):
            config_for(PLAN_A, ssh_key="a\nb")

    def test_selection_json_embedded_roundtrips(self):
        cmds = config_for(PLAN_A)["custom_commands"][0]
        body = cmds.split("<<'COMMONS_SELECTION_EOF'\n")[1].split("\nCOMMONS_SELECTION_EOF")[0]
        self.assertEqual(json.loads(body), selection())
        self.assertIn("/etc/commons/selection.json", cmds)

    def test_credentials_hold_the_password_not_the_config(self):
        cfg = config_for(PLAN_A)
        creds = pi.build_creds("s3cret-pw")
        self.assertNotIn("s3cret-pw", json.dumps(cfg))
        self.assertEqual(creds["users"][0]["username"], "commons")
        self.assertTrue(creds["users"][0]["sudo"])


class FirstbootUnit(unittest.TestCase):
    def test_content(self):
        u = pi.firstboot_unit(containers=False, postgres=True)
        self.assertIn("Type=oneshot", u)
        self.assertIn("ConditionPathExists=!/var/lib/commons/firstboot.done", u)
        self.assertIn("After=network-online.target postgresql.service", u)
        self.assertNotIn("docker", u)
        self.assertIn("ExecStart=/usr/local/bin/commons-setup --config /etc/commons/selection.json --yes", u)
        # stamp is written by ExecStartPost, which systemd runs only if ExecStart succeeded
        self.assertRegex(u, r"ExecStartPost=.*/var/lib/commons/firstboot\.done")
        self.assertIn("WantedBy=multi-user.target", u)
        d = pi.firstboot_unit(containers=True, postgres=False)
        self.assertIn("After=network-online.target docker.service", d)
        self.assertNotIn("postgresql", d)

    def test_unit_is_enabled_in_chroot(self):
        cmds = "".join(config_for(PLAN_A)["custom_commands"])
        self.assertIn("systemctl enable commons-firstboot.service", cmds)


LSBLK = {"blockdevices": [
    {"name": "sda", "path": "/dev/sda", "size": 500 * GIB, "model": "Disk A ", "type": "disk",
     "ro": False, "mountpoints": [None], "children": [
         {"name": "sda1", "path": "/dev/sda1", "size": GIB, "type": "part", "ro": False, "mountpoints": [None]}]},
    {"name": "sdb", "path": "/dev/sdb", "size": 8 * GIB, "model": "USB", "type": "disk", "ro": False,
     "mountpoints": [None], "children": [
         {"name": "sdb1", "path": "/dev/sdb1", "size": 8 * GIB, "type": "part", "ro": False,
          "mountpoints": ["/run/archiso/bootmnt"]}]},
    {"name": "loop0", "path": "/dev/loop0", "size": GIB, "type": "loop", "ro": True, "mountpoints": [None]},
    {"name": "sr0", "path": "/dev/sr0", "size": GIB, "type": "rom", "ro": True, "mountpoints": [None]},
]}


def fake_run_factory(archinstall_rc=0, calls=None):
    calls = calls if calls is not None else []

    def run(cmd, **kw):
        calls.append(cmd)
        if cmd[0] == "lsblk":
            return SimpleNamespace(stdout=json.dumps(LSBLK), returncode=0)
        return SimpleNamespace(returncode=archinstall_rc)
    return run, calls


class DiskGate(unittest.TestCase):
    def test_lsblk_listing_is_read_only_and_filters(self):
        run, calls = fake_run_factory()
        disks = pi.list_block_devices(run)
        self.assertEqual([d["path"] for d in disks], ["/dev/sda"])
        self.assertEqual(calls, [pi.LSBLK_CMD])
        self.assertEqual(disks[0]["model"], "Disk A")

    def test_confirm_requires_exact_device_name(self):
        d = {"path": "/dev/sda", "name": "sda", "size": GIB, "model": ""}
        for wrong in ("", "y", "yes", "sdb", "/dev/sdb", "/dev/sda1", "SDA"):
            self.assertFalse(pi.confirm_destructive(d, ask=lambda _p, w=wrong: w, out=lambda *_: None), wrong)
        self.assertTrue(pi.confirm_destructive(d, ask=lambda _p: "/dev/sda", out=lambda *_: None))
        self.assertTrue(pi.confirm_destructive(d, ask=lambda _p: " sda ", out=lambda *_: None))

    def test_choose_disk_preset_must_be_listed(self):
        disks = [{"path": "/dev/sda", "name": "sda", "size": GIB, "model": ""}]
        self.assertEqual(pi.choose_disk(disks, preset="sda")["path"], "/dev/sda")
        with self.assertRaises(SystemExit):
            pi.choose_disk(disks, preset="/dev/sdb")

    def test_validators(self):
        self.assertTrue(pi.valid_hostname("node-1"))
        self.assertFalse(pi.valid_hostname("-bad"))
        self.assertFalse(pi.valid_hostname("a.b"))
        self.assertTrue(pi.valid_domain("example.org"))
        self.assertFalse(pi.valid_domain("localhost"))
        self.assertTrue(pi.valid_email("a@example.org"))
        self.assertFalse(pi.valid_email("a@b"))
        self.assertTrue(pi.valid_timezone("UTC"))
        self.assertFalse(pi.valid_timezone("../etc/passwd"))


class MainFlow(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.patches = [
            mock.patch.object(pi, "load_catalog", return_value={"services": []}),
            mock.patch.object(pi, "resolve_plan", return_value=PLAN_B),
            mock.patch.object(pi.os, "geteuid", return_value=0),
            mock.patch.object(pi.os.path, "isdir", side_effect=lambda p: True if p == "/sys/firmware/efi" else REAL_ISDIR(p)),
            mock.patch.object(pi.shutil, "which", return_value="/usr/bin/archinstall"),
            mock.patch.object(pi.os.path, "ismount", return_value=True),
            mock.patch.object(pi, "copy_commons_tree"),
        ]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)
        self.argv = ["--disk", "/dev/sda", "--hostname", "node1", "--domain", "example.org",
                     "--admin-email", "a@example.org", "--timezone", "UTC", "--select", "tables",
                     "--out-dir", self.tmp.name]

    def archinstall_calls(self, calls):
        return [c for c in calls if c[0] == "archinstall"]

    def test_dry_run_runs_nothing_and_needs_no_confirmation(self):
        run, calls = fake_run_factory()
        out = []
        rc = pi.main(self.argv + ["--dry-run"], ask=lambda p: self.fail("asked: " + p),
                     out=out.append, run=run)
        self.assertEqual(rc, 0)
        self.assertEqual(self.archinstall_calls(calls), [])
        self.assertTrue(any("archinstall --config" in line and "--silent" in line for line in out))
        d = Path(self.tmp.name)
        for name in ("user_configuration.json", "user_credentials.json", "selection.json"):
            self.assertTrue((d / name).exists(), name)
        self.assertEqual((d / "user_credentials.json").stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads((d / "selection.json").read_text())["domain"], "example.org")

    def test_wrong_confirmation_aborts_before_archinstall(self):
        run, calls = fake_run_factory()
        rc = pi.main(self.argv, ask=lambda _p: "yes", out=lambda *_: None, run=run)
        self.assertEqual(rc, 1)
        self.assertEqual(self.archinstall_calls(calls), [])
        self.assertFalse((Path(self.tmp.name) / "user_credentials.json").exists())

    def test_typed_device_name_runs_archinstall_then_copies_tree(self):
        run, calls = fake_run_factory()
        out = []
        rc = pi.main(self.argv, ask=lambda _p: "/dev/sda", out=out.append, run=run,
                     verify_layout=lambda _c, _d: None)
        self.assertEqual(rc, 0)
        ai = self.archinstall_calls(calls)
        self.assertEqual(len(ai), 1)
        self.assertEqual(ai[0][0:2], ["archinstall", "--config"])
        self.assertIn("--silent", ai[0])
        pi.copy_commons_tree.assert_called_once()
        self.assertFalse((Path(self.tmp.name) / "user_credentials.json").exists())  # removed after use

    def test_not_root_refused(self):
        with mock.patch.object(pi.os, "geteuid", return_value=1000):
            run, calls = fake_run_factory()
            self.assertEqual(pi.main(self.argv, out=lambda *_: None, run=run), 2)
            self.assertEqual(calls, [])

    def test_archinstall_failure_is_reported_and_tree_not_copied(self):
        run, calls = fake_run_factory(archinstall_rc=1)
        rc = pi.main(self.argv, ask=lambda _p: "sda", out=lambda *_: None, run=run)
        self.assertEqual(rc, 1)
        pi.copy_commons_tree.assert_not_called()


class TreeCopy(unittest.TestCase):
    def test_copy_excludes_vcs_and_node_modules(self):
        with tempfile.TemporaryDirectory() as s, tempfile.TemporaryDirectory() as d:
            src = Path(s)
            (src / "installer").mkdir()
            (src / "installer" / "a.py").write_text("x")
            (src / "node_modules").mkdir()
            (src / "node_modules" / "m.js").write_text("x")
            (src / ".git").mkdir()
            dest = pi.copy_commons_tree(Path(d), src)
            self.assertEqual(dest, Path(d) / "opt" / "commons")
            self.assertTrue((dest / "installer" / "a.py").exists())
            self.assertFalse((dest / "node_modules").exists())
            self.assertFalse((dest / ".git").exists())


class Checklist(unittest.TestCase):
    def test_minimal_checklist_toggle(self):
        cat = {"services": [
            {"id": "core-id", "core": True},
            {"id": "tables", "title": "Tables", "default": True,
             "sovereignty": {"runsOn": "self-hosted", "externalServices": []}},
            {"id": "ai", "title": "AI", "default": False,
             "sovereignty": {"runsOn": "mixed", "externalServices": [{"name": "OpenRouter", "defaultEnabled": False}]}}]}
        answers = iter(["1 2", ""])
        lines = []
        got = pi.minimal_checklist(cat, ask=lambda _p: next(answers), out=lines.append)
        self.assertEqual(got, ["ai"])
        self.assertTrue(any("OpenRouter (off by default)" in l for l in lines))


if __name__ == "__main__":
    unittest.main()

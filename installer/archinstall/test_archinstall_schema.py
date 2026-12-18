# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Validate generated configs with archinstall's own parser (targets 4.5).

Skipped when archinstall (and its dependencies) are not importable, e.g. on a
dev box. Run with a venv that has `pip install archinstall==4.5`.
"""
import json
import shlex
import unittest

import commons_install as pi
from test_commons_install import PLAN_A, PLAN_B, config_for, GIB

import os
import tempfile

_cwd = os.getcwd()
_tmp = tempfile.mkdtemp()
os.chdir(_tmp)  # archinstall drops install.log into cwd when /var/log is not writable
try:
    from archinstall.lib.args import ArchConfig, ArchConfigHandler, Arguments
    from archinstall.lib.models.device import (
        FilesystemType, ModificationStatus, PartitionFlag, PartitionType, Size, SubvolumeModification)
    from archinstall.lib.models.network import NicType
    from archinstall.lib.models.bootloader import Bootloader
    from archinstall.lib.version import get_version
    HAVE = True
except Exception:  # ImportError or a missing native dep such as pyparted
    HAVE = False
os.chdir(_cwd)


def setUpModule():
    os.chdir(_tmp)  # archinstall writes its log lazily, into cwd


def tearDownModule():
    os.chdir(_cwd)


@unittest.skipUnless(HAVE, "archinstall not importable")
class ArchinstallParses(unittest.TestCase):
    def test_version_matches_target(self):
        self.assertTrue(get_version().startswith(pi.TARGET_ARCHINSTALL), get_version())

    def parse(self, cfg):
        # JSON round trip: archinstall reads the file, not our dict
        return ArchConfig.from_config(json.loads(json.dumps(cfg)), Arguments())

    def test_whole_config_parses(self):
        for plan, fs in ((PLAN_A, "ext4"), (PLAN_B, "btrfs")):
            cfg = config_for(plan, fs=fs)
            ac = self.parse(cfg)
            self.assertEqual(ac.hostname, "node1")
            self.assertEqual(ac.timezone, "UTC")
            self.assertEqual(ac.packages, cfg["packages"])
            self.assertEqual(ac.services, cfg["services"])
            self.assertEqual(ac.custom_commands, cfg["custom_commands"])
            self.assertEqual(ac.network_config.type, NicType.MANUAL)
            self.assertEqual(ac.bootloader_config.bootloader, Bootloader.Systemd)
            self.assertIsNone(ac.app_config)  # no audio, bluetooth, firewall, fonts...
            prof = ac.profile_config.profile
            self.assertEqual(prof.name, "Minimal")
            self.assertFalse(prof.is_desktop_profile())
            self.assertFalse(prof.is_xorg_type_profile())
            self.assertIsNone(ac.profile_config.gfx_driver)
            self.assertIsNone(ac.profile_config.greeter)

    def test_credentials_parse(self):
        cfg = config_for(PLAN_A)
        cfg.update(pi.build_creds("pw"))
        users = self.parse(cfg).auth_config.users
        self.assertEqual([u.username for u in users], ["commons"])
        self.assertTrue(users[0].sudo)

    def test_disk_partitions_pass_archinstalls_checks(self):
        # DiskLayoutConfiguration.parse_arg needs a real block device (it looks
        # the path up with pyparted), so apply its per-partition rules directly.
        for fs in ("ext4", "btrfs"):
            parts = config_for(PLAN_A, fs=fs)["disk_config"]["device_modifications"][0]["partitions"]
            total = Size(64 * GIB, pi_unit("B"), parts[0]["start"] and Size.parse_args(parts[0]["start"]).sector_size)
            last_end = None
            for p in parts:
                self.assertEqual(ModificationStatus(p["status"]), ModificationStatus.CREATE)
                PartitionType(p["type"])
                FilesystemType(p["fs_type"])
                for f in p["flags"]:
                    self.assertIsNotNone(PartitionFlag.from_string(f), f)
                start, length = Size.parse_args(p["start"]), Size.parse_args(p["size"])
                self.assertEqual(start, start.align())
                self.assertEqual(length, length.align())
                if last_end is not None:
                    self.assertGreaterEqual(start, last_end)  # no overlap
                last_end = start + length
            self.assertTrue(Size.parse_args(parts[0]["start"]).is_valid_start())
            self.assertLessEqual(last_end, total.gpt_end())
            if fs == "btrfs":
                subvols = SubvolumeModification.parse_args(parts[1]["btrfs"])
                self.assertTrue(any(s.is_root() for s in subvols))

    def test_command_line_is_accepted_by_archinstalls_parser(self):
        handler = object.__new__(ArchConfigHandler)
        parser = handler._define_arguments()
        cmd = pi.archinstall_command(pi.Path("/x/c.json"), pi.Path("/x/u.json"))
        ns = parser.parse_args(cmd[1:])
        self.assertTrue(ns.silent)
        self.assertEqual(str(ns.config), "/x/c.json")
        self.assertEqual(str(ns.creds), "/x/u.json")


def pi_unit(name):
    from archinstall.lib.models.device import Unit
    return Unit[name]


if __name__ == "__main__":
    unittest.main()

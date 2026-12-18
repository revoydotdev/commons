# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Structure test for installer/iso (the ISO itself is never built here)."""
import os
import re
import subprocess
import unittest
from pathlib import Path

ISO = Path(__file__).resolve().parents[1] / "iso"
REPO = ISO.parents[1]

DESKTOP = re.compile(
    r"^(xorg|xorg-.*|wayland|gnome.*|plasma.*|kde-.*|sddm|gdm|lightdm.*|xfce4.*|sway|i3-.*|hyprland|"
    r"pipewire.*|pulseaudio.*|alsa-.*|bluez.*|firefox|chromium|cups|mesa|networkmanager|"
    r"gtk[0-9]*|qt[0-9]*-.*|adwaita-.*|ttf-.*|noto-fonts.*|"
    r"syslinux|grub|memtest86\+.*|reflector|openssh|tmux|vim|nfs-utils|cloud-init|"
    r"ethtool|wireless_tools|wpa_supplicant|dhcpcd|ppp|rp-pppoe|"
    r"clonezilla|ddrescue|testdisk|fsarchiver|partclone|partimage|gpm|mtools|ntfs-3g|"
    r"lvm2|cryptsetup|mdadm|dmraid|nvme-cli|sg3_utils|smartmontools|hdparm|"
    r"zsh|grml-zsh-config|terminus-font|tree|rsync|git|curl|wget|b43-fwcutter|"
    r"broadcom-wl|sof-firmware|espeakup|brltty|edk2-shell|livecd-sounds|"
    r"xl2tpd|openconnect|openvpn|vpnc|pptpclient|"
    r"man-db|man-pages|screen|usb_modeswitch|usbmuxd|diffutils|lynx|irssi|"
    r"arch-install-scripts-extra)$")


def packages():
    out = []
    for line in (ISO / "packages.x86_64").read_text().splitlines():
        line = line.split("#")[0].strip()
        if line:
            out.append(line)
    return out


def profiledef():
    script = f'declare -A file_permissions; source "{ISO / "profiledef.sh"}"; declare -p bootmodes buildmodes file_permissions ' \
             'iso_name install_dir arch pacman_conf airootfs_image_type'
    r = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True)
    return r.stdout


class ProfileDef(unittest.TestCase):
    def test_required_variables(self):
        out = profiledef()
        for name in ("iso_name", "install_dir", "arch", "pacman_conf", "airootfs_image_type"):
            self.assertIn(f"declare -- {name}=", out)
        self.assertIn('arch="x86_64"', out)
        self.assertIn('pacman_conf="pacman.conf"', out)
        self.assertIn('airootfs_image_type="squashfs"', out)
        self.assertIn("buildmodes=([0]=\"iso\")", out)

    def test_uefi_only_boot(self):
        out = profiledef()
        self.assertIn('uefi.systemd-boot', out)
        self.assertNotIn('syslinux', out)
        self.assertTrue((ISO / "efiboot/loader/loader.conf").is_file())
        entry = (ISO / "efiboot/loader/entries/01-archiso-linux.conf").read_text()
        self.assertIn("archisobasedir=%INSTALL_DIR%", entry)

    def test_installer_wrapper_is_executable_by_profile(self):
        self.assertIn("/usr/local/bin/commons-install", profiledef())
        w = ISO / "airootfs/usr/local/bin/commons-install"
        self.assertTrue(os.access(w, os.X_OK))
        target = re.search(r"exec \S+ (\S+\.py)", w.read_text()).group(1)
        self.assertTrue(target.startswith("/opt/commons-installer/"))
        self.assertTrue((REPO / target.removeprefix("/opt/commons-installer/")).is_file(), target)


class Packages(unittest.TestCase):
    def test_no_desktop_audio_bluetooth_or_extras(self):
        bad = [p for p in packages() if DESKTOP.match(p)]
        self.assertEqual(bad, [])

    def test_has_what_the_installer_needs(self):
        pk = packages()
        for need in ("base", "linux", "linux-firmware", "mkinitcpio-archiso", "archinstall",
                     "python", "arch-install-scripts", "parted", "dosfstools", "e2fsprogs", "btrfs-progs"):
            self.assertIn(need, pk)
        self.assertEqual(len(pk), len(set(pk)))
        self.assertLessEqual(len(pk), 30)

    def test_pacman_conf_official_repos_only(self):
        conf = (ISO / "pacman.conf").read_text()
        repos = re.findall(r"^\[(\w+)\]", conf, re.M)
        self.assertEqual(repos, ["options", "core", "extra"])


class Airootfs(unittest.TestCase):
    def test_motd_tells_operator_what_to_run(self):
        self.assertIn("commons-install", (ISO / "airootfs/etc/motd").read_text())

    def test_enabled_service_links_point_at_system_units(self):
        wants = ISO / "airootfs/etc/systemd/system/multi-user.target.wants"
        names = sorted(p.name for p in wants.iterdir())
        self.assertEqual(names, ["iwd.service", "systemd-networkd.service", "systemd-resolved.service"])
        for p in wants.iterdir():
            self.assertTrue(p.is_symlink())
            self.assertEqual(os.readlink(p), f"/usr/lib/systemd/system/{p.name}")

    def test_no_sshd_on_the_live_medium(self):
        self.assertFalse((ISO / "airootfs/etc/systemd/system/multi-user.target.wants/sshd.service").exists())


class BuildScript(unittest.TestCase):
    def setUp(self):
        self.script = ISO / "build-iso.sh"
        self.text = self.script.read_text()

    def test_syntax(self):
        subprocess.run(["bash", "-n", str(self.script)], check=True)

    @unittest.skipIf(os.geteuid() == 0, "refusal path only observable as non-root")
    def test_refuses_without_root(self):
        r = subprocess.run([str(self.script)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 1)
        self.assertIn("must run as root", r.stderr)

    def test_checks_for_mkarchiso(self):
        self.assertIn("command -v mkarchiso", self.text)
        self.assertIn("archiso", self.text)

    def test_stages_installer_tree_into_the_image(self):
        self.assertIn("airootfs/opt/commons-installer", self.text)
        for needed in ("installer/archinstall/commons_install.py", "installer/catalog.json", "installer/commons_setup"):
            self.assertIn(needed, self.text)
        # whole tree is staged, with only VCS/dependency/build dirs excluded
        for excl in (".git", "node_modules"):
            self.assertIn(f"--exclude={excl}", self.text)
        self.assertNotIn("--exclude=installer", self.text)
        self.assertNotIn("--exclude=deploy", self.text)

    def test_does_not_write_into_the_repo_profile(self):
        self.assertIn('cp -a "$HERE/profiledef.sh"', self.text)
        self.assertRegex(self.text, r'STAGE="\$WORK/profile"')


if __name__ == "__main__":
    unittest.main()

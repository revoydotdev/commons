# Commons installer

Goal: an operator ticks the services they want and ends up with a minimal Arch
host running those services and nothing else.

Three ways in, one engine (`commons-setup`, in `installer/commons_setup/`):

| Situation | Command |
|---|---|
| Blank machine | Boot the Commons ISO, run `commons-install` |
| Existing Arch host (shell) | `commons-setup` (checklist) or `commons-setup --select a,b,c --yes` |
| Existing Arch host (browser) | `commons-setup --gui` (127.0.0.1 only, one-time token on the console; reach it over an SSH tunnel) |

`commons-setup` and its catalog are owned by the installer-core workstream; this
directory covers the ISO path only.

## 1. ISO + `commons-install`

`commons-install` (`installer/archinstall/commons_install.py`, Python stdlib only)
asks for:

1. the disk (listed with `lsblk`, read-only; the live medium is hidden),
2. hostname, domain, first-admin email, timezone,
3. services (commons_setup's checklist if importable, otherwise a built-in one
   that shows each service's `runsOn` and external services).

It then resolves the plan, writes three files under `--out-dir`
(default `/root/commons-install`, mode 0700) and runs archinstall:

- `user_configuration.json` - the archinstall config,
- `user_credentials.json` - password for the `commons` operator account (0600,
  deleted after archinstall returns; the password is printed once),
- `selection.json` - copied into the target as `/etc/commons/selection.json`.

```
archinstall --config user_configuration.json --creds user_credentials.json --silent
```

Before archinstall starts you must type the device name (`/dev/sda` or `sda`).
Anything else aborts with nothing changed. There is no flag to skip this.
`--dry-run` writes the files, prints the command, and touches no disk and
asks no destructive question. Other flags prefill answers for scripted use:
`--disk --hostname --domain --admin-email --timezone --select --fs {ext4,btrfs}
--ssh-authorized-key FILE --out-dir --mountpoint`.

Target version: **archinstall 4.5** (PyPI; requires Python 3.14, which is what
Arch ships). The schema was read from that release's source
(`lib/args.py`, `lib/models/*.py`, `scripts/guided.py`). 3.x and 2.x use
different keys; `version` in the generated file records the target.

### What "stripped down" means here

- archinstall profile `Minimal`: no desktop, no xorg, no greeter, no GPU driver.
  No `app_config`, so no audio server, bluetooth, printing, firewall or fonts.
- Packages = `openssh python sudo` + `plan.pacman` + `docker` only when
  `plan.containers` is non-empty. A desktop, audio or bluetooth package in a
  plan is refused at generation time. No AUR helper, no base-devel, no editors
  beyond what `base` brings.
- Network: systemd-networkd + systemd-resolved (archinstall network type
  `manual`, DHCP on `en*`). They are part of systemd, so zero extra packages.
  NetworkManager would add dozens of packages (wpa_supplicant, polkit,
  modemmanager, ...) to a headless server with one wired port. A Wi-Fi host
  can install `iwd` afterwards.
- Disk: GPT, 1 GiB FAT32 `/boot` (ESP), root on the rest as ext4 or btrfs
  (`@ @home @log @pkg`). No LVM, no encryption, no swap partition, no
  separate `/home`. systemd-boot, so the target must boot in UEFI mode.
- Kernel `linux`, locale `en_US.UTF-8`, keymap `us`. Change them after install
  or edit the generated JSON and run archinstall yourself.
- Root is locked; login is the `commons` user with sudo (random password, or an
  SSH key via `--ssh-authorized-key`). `sshd` is enabled.

### What runs at first boot

Containers, database and migrations cannot run inside the install chroot, so
archinstall's `custom_commands` (each is a bash script run in the chroot
after packages and services) only write files and enable one unit:

- `/etc/commons/selection.json`
- `/usr/local/bin/commons-setup` (wrapper: `python3 -m commons_setup` with the
  tree in `/opt/commons`)
- `/etc/systemd/system/commons-firstboot.service`, enabled

`commons-install` then copies the Commons tree to `/opt/commons` on the mounted
target (archinstall leaves it mounted; a chroot command cannot see the live
ISO).

`commons-firstboot.service` is a oneshot that is skipped once
`/var/lib/commons/firstboot.done` exists, orders itself after
`network-online.target` (plus `docker.service` when containers are selected,
`postgresql.service` when PostgreSQL is installed), and runs
`commons-setup --config /etc/commons/selection.json --yes`. The stamp is
written by `ExecStartPost`, which systemd runs only if setup succeeded; on
failure it retries every 60 s. Watch it with `journalctl -fu commons-firstboot`.

### Re-running, and adding a service later

`commons-setup` is idempotent. To re-run: `sudo commons-setup --config
/etc/commons/selection.json --yes`, or `sudo rm /var/lib/commons/firstboot.done &&
sudo systemctl start commons-firstboot`. To add a service, add its id to
`select` in `/etc/commons/selection.json` (or run `commons-setup` interactively
and save) and re-run. Nothing is removed by a re-run. A service that does not
exist in the catalog is added to `installer/catalog-overrides.json` (packages,
containers, units, ports, requires) and the catalog is regenerated.

## 2. The ISO profile (`installer/iso/`)

Derived from archiso's `releng` profile, written from the profile's structure
as known when this was authored; no archiso was available to diff against, so
compare with `/usr/share/archiso/configs/releng` before the first build.

Removed from releng, and why:

| Removed | Why |
|---|---|
| BIOS boot (`bios.syslinux`), `syslinux`, `memtest86+`, `edk2-shell` | the generated layout is UEFI-only; a BIOS entry would start installs that cannot boot |
| `grub` | only used for releng's GRUB boot mode |
| `openssh` and sshd on the live medium | the installer is run at the console; no remote attack surface while disks are erased |
| `reflector`, `cloud-init` | archinstall manages mirrors; no cloud use case |
| `wpa_supplicant`, `dhcpcd`, `networkmanager`, `ppp`, `rp-pppoe`, `xl2tpd`, `openconnect`, `openvpn`, `vpnc`, `pptpclient`, `wireless_tools`, `ethtool`, `usb_modeswitch`, `b43-fwcutter`, `broadcom-wl` | systemd-networkd handles wired DHCP; `iwd` (kept) handles Wi-Fi |
| `lvm2`, `cryptsetup`, `mdadm`, `dmraid`, `nvme-cli`, `smartmontools`, `hdparm`, `sg3_utils` | the layout has no LVM/RAID/LUKS |
| `clonezilla`, `ddrescue`, `testdisk`, `fsarchiver`, `partclone`, `partimage`, `ntfs-3g`, `mtools` | rescue tooling, not installation |
| `espeakup`, `brltty`, `livecd-sounds`, `alsa-utils`, `sof-firmware` | speech/audio; no sound on a server install |
| `zsh`, `grml-zsh-config`, `vim`, `tmux`, `screen`, `tree`, `rsync`, `git`, `curl`, `wget`, `man-db`, `man-pages`, `lynx`, `irssi`, `terminus-font`, `nfs-utils`, `usbmuxd`, `gpm`, `diffutils` | convenience tools; `nano` and `less` stay |

Kept: `base linux linux-firmware mkinitcpio mkinitcpio-archiso intel-ucode
amd-ucode archinstall python arch-install-scripts parted dosfstools e2fsprogs
btrfs-progs util-linux iwd nano less`.

Added: `archinstall`, `python` (for archinstall and the installer),
`/usr/local/bin/commons-install`, `/etc/motd` telling the operator to run it,
a systemd-networkd DHCP profile for `en*`/`eth*`, root autologin on tty1 (as
in releng), and the Commons tree at `/opt/commons-installer`.

Build (needs root and the `archiso` package; refuses otherwise):

```
sudo installer/iso/build-iso.sh [--work DIR] [--out DIR]
```

It copies the profile to `work/profile`, tars the repository into
`airootfs/opt/commons-installer` (everything except `.git`, `node_modules`,
`__pycache__`, `installer/iso/work|out`), and runs `mkarchiso`. The repository
profile is not modified. It refuses to build if `installer/catalog.json` or
`installer/commons_setup/` is absent. Boot the result in UEFI mode, log in
(autologin), run `commons-install`.

## 3. What is tested, and what is not

Tested (`python3 -m unittest discover -s installer/archinstall`):

- configuration generation for several selections: no desktop/audio/bluetooth
  packages, docker only with containers, unit content, custom-command bash
  syntax, disk layout arithmetic, the typed-device confirmation gate, the
  dry-run guarantee that archinstall is not invoked, lsblk parsing;
- with `pip install archinstall==4.5` importable (skipped otherwise): the
  config is parsed by archinstall's own `ArchConfig.from_config`, partitions
  are checked with its `Size`/flag/filesystem models, and the command line is
  accepted by its argument parser;
- ISO profile structure (`profiledef.sh`, package list, wrapper, motd,
  staging of the installer into the image). `build-iso.sh` is syntax-checked
  and its non-root refusal is exercised.

Not tested: **no real install was run, no ISO was built, no VM booted.**
Unverified: archinstall's disk parsing against a real device (its parser needs
one; only the per-partition rules were checked), the custom commands
executing in a real chroot, systemd-boot + archiso boot entries, the
`commons-firstboot` unit on a real boot, and the interface to `commons_setup`
(`resolve(catalog, selection)`, a `commons_setup/__main__.py` accepting
`--config --yes`, and the selection document shape `{select, domain, hostname,
admin_email, timezone}`), which was coded against the agreed contract before
that package existed. The adapter functions at the top of `commons_install.py`
are the only place to change when it lands.

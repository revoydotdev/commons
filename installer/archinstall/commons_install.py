#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""commons-install: install a minimal Commons host from the live ISO.

Asks for a disk, hostname, domain, admin email, timezone and services, writes
an archinstall user configuration plus /etc/commons/selection.json, and then runs
archinstall non-interactively. Packages, containers and database work are NOT
done in the chroot; a oneshot unit (commons-firstboot.service) runs
`commons-setup` on first boot.

Targets archinstall 4.5 (see TARGET_ARCHINSTALL). Python stdlib only.
Nothing here touches a disk unless the operator types the device name at the
final confirmation; `--dry-run` never does.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

TARGET_ARCHINSTALL = "4.5"
REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALLER_DIR = REPO_ROOT / "installer"
TARGET_TREE = "/opt/commons"
SELECTION_PATH = "/etc/commons/selection.json"
STAMP_PATH = "/var/lib/commons/firstboot.done"
ADMIN_USER = "commons"

# Always installed: python runs commons-setup, openssh is the way in, sudo is for
# the operator account. Everything else comes from the resolved plan.
BASE_PACKAGES = ["openssh", "python", "sudo"]
# No archinstall profile besides "Minimal" is ever emitted; this is the
# belt-and-braces list the tests and the generator both check against.
FORBIDDEN_PACKAGE_PATTERNS = (
    r"^xorg", r"^xorg-", r"^wayland$", r"^gnome", r"^plasma", r"^kde-", r"^sddm$",
    r"^gdm$", r"^lightdm", r"^xfce", r"^i3", r"^sway$", r"^hyprland$",
    r"^pipewire", r"^pulseaudio", r"^alsa-", r"^bluez", r"^firefox", r"^chromium$",
    r"^cups$", r"^mesa$", r"^networkmanager$", r"^paru$", r"^yay$",
)

# ----------------------------------------------------------------------------
# Adapter around commons_setup (built in parallel). Everything that touches its
# API lives in these functions so the merge is a one-place change.
# ----------------------------------------------------------------------------


def _import_setup():
    """Return the commons_setup package, or None if it is not on the path."""
    for p in (str(INSTALLER_DIR),):
        if p not in sys.path:
            sys.path.insert(0, p)
    try:
        import commons_setup  # type: ignore
        return commons_setup
    except ImportError:
        return None


def load_catalog(path: Path | None = None) -> dict:
    with open(path or INSTALLER_DIR / "catalog.json", encoding="utf-8") as fh:
        return json.load(fh)


def catalog_entries(catalog: dict) -> list[dict]:
    if isinstance(catalog, dict):
        entries = catalog.get("components", catalog.get("services", catalog))
    else:
        entries = catalog
    if isinstance(entries, dict):
        entries = list(entries.values())
    return list(entries)


def build_selection(*, services: list[str], domain: str, hostname: str,
                    admin_email: str, timezone: str) -> dict:
    """The selection document handed to resolve() and written to selection.json."""
    return {
        "select": sorted(set(services)),
        "domain": domain,
        "hostname": hostname,
        "admin_email": admin_email,
        "timezone": timezone,
    }


def resolve_plan(catalog: dict, selection: dict):
    """commons_setup.resolve.resolve(catalog, ids, *, domain, admin_email) -> Plan."""
    if _import_setup() is None:
        raise RuntimeError("commons_setup is not importable; expected installer/commons_setup/")
    from commons_setup.resolve import resolve  # type: ignore
    return resolve(catalog, list(selection.get("select") or []),
                   domain=selection.get("domain") or "example.org",
                   admin_email=selection.get("admin_email"))


def plan_field(plan, name: str, default=None):
    if isinstance(plan, dict):
        return plan.get(name, default)
    return getattr(plan, name, default)


def plan_pacman(plan) -> list[str]:
    return [str(p) for p in (plan_field(plan, "pacman") or [])]


def plan_has_containers(plan) -> bool:
    return bool(plan_field(plan, "containers"))


def ask_services(catalog: dict, ask=input, out=print, preselected: list[str] | None = None) -> list[str]:
    """Checklist for services. Prefers commons_setup's UI, else a minimal one."""
    setup = _import_setup()
    if setup is not None:
        from commons_setup.shellui import checklist  # type: ignore
        default = [c["id"] for c in catalog_entries(catalog) if c.get("default") and not c.get("core")]
        chosen = checklist(catalog, preselected if preselected is not None else default, input_fn=ask, out=out)
        if chosen is None:
            raise SystemExit("commons-install: cancelled")
        return [str(c) for c in chosen]
    return minimal_checklist(catalog, ask=ask, out=out, preselected=preselected)


def minimal_checklist(catalog: dict, ask=input, out=print, preselected: list[str] | None = None) -> list[str]:
    entries = catalog_entries(catalog)
    optional = [e for e in entries if not e.get("core")]
    on = set(preselected if preselected is not None else [e["id"] for e in optional if e.get("default")])
    out("Core services (always installed): " +
        (", ".join(e["id"] for e in entries if e.get("core")) or "none"))
    while True:
        out("")
        for i, e in enumerate(optional, 1):
            sov = e.get("sovereignty") or {}
            ext = [x.get("name", "?") + ("" if x.get("defaultEnabled") else " (off by default)")
                   for x in sov.get("externalServices", [])]
            out(f" {i:2}. [{'x' if e['id'] in on else ' '}] {e['id']}: {e.get('title', '')}")
            out(f"       runs on: {sov.get('runsOn', 'unknown')}; external: {', '.join(ext) or 'none'}")
        reply = ask("Toggle numbers (space separated), Enter to accept: ").strip()
        if not reply:
            return sorted(on)
        for tok in reply.split():
            if tok.isdigit() and 1 <= int(tok) <= len(optional):
                sid = optional[int(tok) - 1]["id"]
                on.symmetric_difference_update({sid})
            else:
                out(f"ignored: {tok}")


# ----------------------------------------------------------------------------
# Disk discovery and the destructive-confirmation gate
# ----------------------------------------------------------------------------

LSBLK_CMD = ["lsblk", "--json", "--bytes", "--output", "NAME,PATH,SIZE,MODEL,TYPE,RO,MOUNTPOINTS"]


def list_block_devices(run=subprocess.run) -> list[dict]:
    """Whole disks that are safe candidates. Read-only: lsblk only."""
    res = run(LSBLK_CMD, capture_output=True, text=True, check=True)
    data = json.loads(res.stdout)
    disks = []
    for dev in data.get("blockdevices", []):
        if dev.get("type") != "disk" or dev.get("ro"):
            continue
        if _subtree_mounts(dev, "/run/archiso"):
            continue  # the live medium
        disks.append({
            "path": dev.get("path") or f"/dev/{dev['name']}",
            "name": dev["name"],
            "size": int(dev.get("size") or 0),
            "model": (dev.get("model") or "").strip(),
        })
    return disks


def _subtree_mounts(dev: dict, prefix: str) -> bool:
    for mp in dev.get("mountpoints") or []:
        if mp and mp.startswith(prefix):
            return True
    return any(_subtree_mounts(c, prefix) for c in dev.get("children") or [])


def human_size(n: int) -> str:
    return f"{n / 1024**3:.1f} GiB"


def choose_disk(disks: list[dict], ask=input, out=print, preset: str | None = None) -> dict:
    if not disks:
        raise SystemExit("no installable disk found")
    if preset:
        for d in disks:
            if preset in (d["path"], d["name"]):
                return d
        raise SystemExit(f"{preset} is not an installable disk here")
    for i, d in enumerate(disks, 1):
        out(f" {i}. {d['path']}  {human_size(d['size'])}  {d['model']}")
    while True:
        reply = ask("Disk number: ").strip()
        if reply.isdigit() and 1 <= int(reply) <= len(disks):
            return disks[int(reply) - 1]
        out("not a valid choice")


def confirm_destructive(disk: dict, ask=input, out=print) -> bool:
    """True only if the operator types the device name exactly (path or name)."""
    out(f"\nEVERYTHING on {disk['path']} ({human_size(disk['size'])} {disk['model']}) will be erased.")
    reply = ask(f"Type the device name ({disk['path']}) to continue, anything else aborts: ").strip()
    return reply in (disk["path"], disk["name"])


# ----------------------------------------------------------------------------
# Validation of free-text answers
# ----------------------------------------------------------------------------

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
HOSTNAME_RE = re.compile(rf"^{_LABEL}$")
DOMAIN_RE = re.compile(rf"^(?:{_LABEL}\.)+[a-z]{{2,63}}$")
EMAIL_RE = re.compile(r"^[^@\s]+@(?:" + _LABEL + r"\.)+[a-z]{2,63}$", re.I)
TZ_RE = re.compile(r"^[A-Za-z0-9_+\-]+(?:/[A-Za-z0-9_+\-]+){0,2}$")


def valid_hostname(v: str) -> bool:
    return bool(HOSTNAME_RE.match(v))


def valid_domain(v: str) -> bool:
    return bool(DOMAIN_RE.match(v))


def valid_email(v: str) -> bool:
    return bool(EMAIL_RE.match(v))


def valid_timezone(v: str, zoneinfo_dir: str = "/usr/share/zoneinfo") -> bool:
    if not TZ_RE.match(v):
        return False
    if os.path.isdir(zoneinfo_dir):
        return os.path.isfile(os.path.join(zoneinfo_dir, v))
    return True  # not on a system with tzdata (tests, dev box): shape check only


def prompt(label: str, check, preset: str | None, ask=input, out=print, default: str | None = None) -> str:
    if preset is not None:
        if not check(preset):
            raise SystemExit(f"invalid {label}: {preset!r}")
        return preset
    while True:
        suffix = f" [{default}]" if default else ""
        v = ask(f"{label}{suffix}: ").strip() or (default or "")
        if check(v):
            return v
        out(f"invalid {label}")


# ----------------------------------------------------------------------------
# archinstall configuration (schema of archinstall 4.5, read from its source:
# lib/args.py ArchConfig.from_config, lib/models/{device,network,profile}.py)
# ----------------------------------------------------------------------------

MIB = 1024 * 1024
BOOT_MIB = 1024  # archinstall's own default ESP/boot size


def _size(value_mib: int) -> dict:
    return {"value": int(value_mib), "unit": "MiB",
            "sector_size": {"value": 512, "unit": "B"}}


def build_disk_config(device_path: str, size_bytes: int, fs: str = "ext4") -> dict:
    """GPT: 1 GiB FAT32 /boot (ESP) + root over the rest. Nothing clever."""
    if fs not in ("ext4", "btrfs"):
        raise ValueError("fs must be ext4 or btrfs")
    total_mib = size_bytes // MIB
    root_start = 1 + BOOT_MIB
    root_len = total_mib - root_start - 1  # leave 1 MiB for the backup GPT
    if root_len < 8 * 1024:
        raise ValueError("disk too small: need at least about 10 GiB")
    root: dict = {
        "btrfs": [], "dev_path": None, "flags": [], "fs_type": fs,
        "mount_options": [], "mountpoint": "/", "obj_id": "commons-root",
        "size": _size(root_len), "start": _size(root_start),
        "status": "create", "type": "primary",
    }
    if fs == "btrfs":
        root["mountpoint"] = None
        root["btrfs"] = [
            {"name": "@", "mountpoint": "/"},
            {"name": "@home", "mountpoint": "/home"},
            {"name": "@log", "mountpoint": "/var/log"},
            {"name": "@pkg", "mountpoint": "/var/cache/pacman/pkg"},
        ]
    boot = {
        "btrfs": [], "dev_path": None, "flags": ["boot", "esp"], "fs_type": "fat32",
        "mount_options": [], "mountpoint": "/boot", "obj_id": "commons-boot",
        "size": _size(BOOT_MIB), "start": _size(1),
        "status": "create", "type": "primary",
    }
    cfg: dict = {
        "config_type": "default_layout",
        "device_modifications": [
            {"device": device_path, "partitions": [boot, root], "wipe": True}
        ],
    }
    if fs == "btrfs":
        cfg["btrfs_options"] = {"snapshot_config": None}
    return cfg


def target_packages(plan) -> list[str]:
    pkgs = list(BASE_PACKAGES) + plan_pacman(plan)
    if plan_has_containers(plan):
        pkgs.append("docker")
    seen, out = set(), []
    for p in pkgs:
        if p not in seen:
            seen.add(p)
            out.append(p)
    for p in out:
        for pat in FORBIDDEN_PACKAGE_PATTERNS:
            if re.search(pat, p):
                raise ValueError(f"package {p!r} would pull in a desktop/audio/bluetooth stack")
    return out


def target_services(plan) -> list[str]:
    # systemd-networkd/-resolved are enabled by archinstall's network_config
    # type "manual"; listing them again would be harmless but redundant.
    svcs = ["sshd.service"]
    if plan_has_containers(plan):
        svcs.append("docker.service")
    return svcs


def firstboot_unit(*, containers: bool, postgres: bool) -> str:
    after = ["network-online.target"]
    wants = ["network-online.target"]
    if containers:
        after.append("docker.service")
        wants.append("docker.service")
    if postgres:
        after.append("postgresql.service")
    return f"""[Unit]
Description=Commons first-boot setup (packages, containers, database, first admin)
Documentation=file://{TARGET_TREE}/installer/README.md
After={' '.join(after)}
Wants={' '.join(wants)}
ConditionPathExists=!{STAMP_PATH}

[Service]
Type=oneshot
ExecStart=/usr/local/bin/commons-setup --config {SELECTION_PATH} --yes
ExecStartPost=/usr/bin/install -D -m 0644 /dev/null {STAMP_PATH}
TimeoutStartSec=2h
Restart=on-failure
RestartSec=60
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
"""


SETUP_WRAPPER = f"""#!/bin/sh
# Installed by commons-install. Runs the Commons setup engine from {TARGET_TREE}.
cd {TARGET_TREE} || exit 1
PYTHONPATH={TARGET_TREE}/installer exec /usr/bin/python3 -m commons_setup "$@"
"""


def _heredoc(path: str, content: str, mode: str, tag: str) -> str:
    if tag in content:
        raise ValueError("heredoc tag collides with content")
    return (f"install -d \"$(dirname {path})\"\n"
            f"cat > {path} <<'{tag}'\n{content}{'' if content.endswith(chr(10)) else chr(10)}{tag}\n"
            f"chmod {mode} {path}\n")


def build_custom_commands(*, selection: dict, containers: bool, postgres: bool,
                          ssh_key: str | None = None) -> list[str]:
    """archinstall runs each entry as its own bash script inside the chroot
    (installer.py run_custom_user_commands), after packages and services."""
    sel_json = json.dumps(selection, indent=2, sort_keys=True) + "\n"
    cmds = [
        _heredoc(SELECTION_PATH, sel_json, "0640", "COMMONS_SELECTION_EOF"),
        _heredoc("/usr/local/bin/commons-setup", SETUP_WRAPPER, "0755", "COMMONS_WRAPPER_EOF"),
        _heredoc("/etc/systemd/system/commons-firstboot.service",
                 firstboot_unit(containers=containers, postgres=postgres), "0644", "COMMONS_UNIT_EOF")
        + "install -d -m 0755 /var/lib/commons " + TARGET_TREE + "\n"
        + "systemctl enable commons-firstboot.service\n",
    ]
    if ssh_key:
        key = ssh_key.strip()
        if "\n" in key or "'" in key:
            raise ValueError("ssh key must be a single public key line")
        cmds.append(
            f"install -d -m 0700 -o {ADMIN_USER} -g {ADMIN_USER} /home/{ADMIN_USER}/.ssh\n"
            f"printf '%s\\n' '{key}' > /home/{ADMIN_USER}/.ssh/authorized_keys\n"
            f"chown {ADMIN_USER}:{ADMIN_USER} /home/{ADMIN_USER}/.ssh/authorized_keys\n"
            f"chmod 0600 /home/{ADMIN_USER}/.ssh/authorized_keys\n")
    return cmds


def build_archinstall_config(*, device_path: str, size_bytes: int, hostname: str,
                             timezone: str, plan, selection: dict, fs: str = "ext4",
                             ssh_key: str | None = None) -> dict:
    """Network: type 'manual' = systemd-networkd + systemd-resolved, both part
    of systemd, so zero extra packages. NetworkManager would add roughly 30
    packages (wpa_supplicant, modemmanager, polkit, ...) for a headless server
    whose NIC is a single DHCP ethernet port. Wi-Fi hosts can add iwd later."""
    containers = plan_has_containers(plan)
    postgres = any(p.startswith("postgresql") for p in plan_pacman(plan))
    return {
        "version": TARGET_ARCHINSTALL,
        "script": "guided",
        "archinstall-language": "English",
        "hostname": hostname,
        "timezone": timezone,
        "ntp": True,
        "kernels": ["linux"],
        "locale_config": {"kb_layout": "us", "sys_enc": "UTF-8", "sys_lang": "en_US"},
        "bootloader_config": {"bootloader": "Systemd-boot", "uki": False, "removable": False},
        "disk_config": build_disk_config(device_path, size_bytes, fs),
        "profile_config": {"profile": {"main": "Minimal", "details": []}},
        "network_config": {"type": "manual", "nics": [
            {"iface": "en*", "ip": None, "dhcp": True, "gateway": None, "dns": []}]},
        "packages": target_packages(plan),
        "services": target_services(plan),
        "custom_commands": build_custom_commands(
            selection=selection, containers=containers, postgres=postgres, ssh_key=ssh_key),
    }


def build_creds(password: str) -> dict:
    return {"users": [{"username": ADMIN_USER, "!password": password, "sudo": True}]}


def archinstall_command(config_path: Path, creds_path: Path) -> list[str]:
    return ["archinstall", "--config", str(config_path), "--creds", str(creds_path), "--silent"]


# ----------------------------------------------------------------------------
# Writing, copying, running
# ----------------------------------------------------------------------------


def write_json_private(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, sort_keys=True)
        fh.write("\n")


def copy_commons_tree(dest_root: Path, src: Path = REPO_ROOT) -> Path:
    """Copy the Commons tree into the installed system at <dest_root>/opt/commons.
    archinstall leaves the target mounted when it returns, which is why this
    can run afterwards; a chroot custom command cannot see the live ISO."""
    dest = dest_root / TARGET_TREE.lstrip("/")
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(src, dest, symlinks=True, ignore=shutil.ignore_patterns(
        ".git", "node_modules", "__pycache__", "*.pyc", "work", "out"))
    return dest


def parse_args(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="commons-install", description=(__doc__ or "").split("\n\n")[0])
    p.add_argument("--disk", help="target disk, e.g. /dev/sda (otherwise asked)")
    p.add_argument("--hostname")
    p.add_argument("--domain")
    p.add_argument("--admin-email")
    p.add_argument("--timezone")
    p.add_argument("--select", help="comma-separated service ids (otherwise a checklist)")
    p.add_argument("--fs", choices=("ext4", "btrfs"), default="ext4")
    p.add_argument("--ssh-authorized-key", metavar="FILE",
                   help="public key file to install for the 'commons' operator account")
    p.add_argument("--out-dir", default="/root/commons-install")
    p.add_argument("--mountpoint", default="/mnt")
    p.add_argument("--dry-run", action="store_true",
                   help="write the configs and print the archinstall command; touch nothing")
    return p.parse_args(argv)


def verify_layout_with_archinstall(cfg_path: Path, device_path: str) -> str | None:
    """Parse the config with archinstall itself; return an error string or None.

    archinstall 4.5 silently skips a device_modifications entry whose device it
    cannot find (DiskLayoutConfiguration.parse_arg: `if not device: continue`),
    which would turn a wrong disk path into an install with no partitioning.
    """
    try:
        from archinstall.lib.args import ArchConfig, Arguments  # type: ignore
    except Exception as exc:  # noqa: BLE001 - any import failure means we cannot check
        return f"cannot import archinstall to check the disk layout: {exc}"
    with open(cfg_path, encoding="utf-8") as fh:
        parsed = ArchConfig.from_config(json.load(fh), Arguments())
    mods = list(getattr(parsed.disk_config, "device_modifications", None) or [])
    if not mods:
        return f"archinstall did not recognise {device_path}; the disk layout would be dropped"
    if not any(getattr(m, "partitions", None) for m in mods):
        return f"archinstall parsed no partitions for {device_path}"
    return None


def main(argv=None, *, ask=input, out=print, run=subprocess.run,
         verify_layout=verify_layout_with_archinstall) -> int:
    args = parse_args(argv)
    dry = args.dry_run
    if not dry and os.geteuid() != 0:
        out("commons-install must run as root (it partitions a disk). Use --dry-run to preview.")
        return 2
    if not dry and not os.path.isdir("/sys/firmware/efi"):
        out("This machine did not boot in UEFI mode. The generated layout is GPT + ESP + "
            "systemd-boot; reboot the ISO in UEFI mode.")
        return 2
    if shutil.which("archinstall") is None and not dry:
        out("archinstall is not installed on this system.")
        return 2

    catalog = load_catalog()
    disks = list_block_devices(run)
    disk = choose_disk(disks, ask=ask, out=out, preset=args.disk)
    hostname = prompt("Hostname", valid_hostname, args.hostname, ask, out)
    domain = prompt("Domain (public DNS name)", valid_domain, args.domain, ask, out)
    email = prompt("First admin email", valid_email, args.admin_email, ask, out)
    tz = prompt("Timezone (e.g. America/New_York)", valid_timezone, args.timezone, ask, out, default="UTC")
    if args.select is not None:
        services = [s for s in args.select.split(",") if s]
    else:
        services = ask_services(catalog, ask=ask, out=out)

    selection = build_selection(services=services, domain=domain, hostname=hostname,
                                admin_email=email, timezone=tz)
    plan = resolve_plan(catalog, selection)
    for w in plan_field(plan, "warnings", []) or []:
        out(f"warning: {w}")
    ssh_key = Path(args.ssh_authorized_key).read_text() if args.ssh_authorized_key else None

    config = build_archinstall_config(
        device_path=disk["path"], size_bytes=disk["size"], hostname=hostname, timezone=tz,
        plan=plan, selection=selection, fs=args.fs, ssh_key=ssh_key)
    password = secrets.token_urlsafe(15)
    outdir = Path(args.out_dir)
    cfg_path, creds_path = outdir / "user_configuration.json", outdir / "user_credentials.json"
    outdir.mkdir(parents=True, exist_ok=True)
    os.chmod(outdir, 0o700)
    write_json_private(cfg_path, config)
    write_json_private(creds_path, build_creds(password))
    write_json_private(outdir / "selection.json", selection)
    cmd = archinstall_command(cfg_path, creds_path)

    out(f"\nWrote {cfg_path}, {creds_path} (0600), {outdir / 'selection.json'}")
    out("Packages: " + " ".join(config["packages"]))
    out("Command:  " + " ".join(cmd))
    if dry:
        out("--dry-run: nothing was run and no disk was touched.")
        return 0

    problem = verify_layout(cfg_path, disk["path"])
    if problem:
        out(f"Refusing to continue: {problem}. Nothing was changed.")
        creds_path.unlink(missing_ok=True)
        return 1
    if not confirm_destructive(disk, ask=ask, out=out):
        out("Aborted. Nothing was changed.")
        creds_path.unlink(missing_ok=True)
        return 1
    try:
        rc = run(cmd).returncode
    finally:
        creds_path.unlink(missing_ok=True)
    if rc != 0:
        out(f"archinstall exited with {rc}; the target may be half-installed. Log: /var/log/archinstall/")
        return rc
    mnt = Path(args.mountpoint)
    if not os.path.ismount(mnt):
        out(f"{mnt} is not mounted any more; copy this tree to {TARGET_TREE} on the new system by hand.")
        return 3
    copy_commons_tree(mnt)
    out(f"\nInstalled. Operator login: {ADMIN_USER} / {password}  (shown once; change it, or use an SSH key)")
    out("Reboot into the new system. commons-firstboot.service then finishes the setup; "
        "follow it with: journalctl -fu commons-firstboot")
    return 0


if __name__ == "__main__":
    sys.exit(main())

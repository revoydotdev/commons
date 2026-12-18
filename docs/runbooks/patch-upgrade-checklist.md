# Runbook: host patch upgrade (${COMMONS_HOST})

Use this before any `pacman -Syu` on `${COMMONS_HOST}`. It is a checklist, not an
automation. Record the pre-upgrade state locally (pending package count, watched
package versions, last full upgrade, running kernel, uptime) rather than
committing host-specific snapshots here.

## Hard rules

- Keep `IgnorePkg = nextcloud` in `/etc/pacman.conf`. See the Nextcloud upgrade
  advisory in the repository docs. Do not lift it as part of a routine patch.
- Keep `openssl-3` installed. The AUR `redis` links `libssl.so.3`.
- Never run a bare `pacman -Sy`. Check with `checkupdates` (`pacman-contrib`).

## Steps

1. Check what is pending, read-only:
   `${COMMONS_HOST} "checkupdates | wc -l; checkupdates | grep -E '^(linux|nodejs|openssl|nginx|php-legacy|postgresql|redis|authelia) '"`
2. Soname check for AUR and foreign binaries before any soname bump, such as
   OpenSSL 4:
   For each foreign package's binaries, run `ldd` and look for `libssl.so.3`
   or `not found`. Use `pacman -Qm` for the list, then `pacman -Ql <pkg>` to find
   the binaries under `/usr/bin` and `/usr/lib`. Run the check through
   `${COMMONS_HOST}` and read only the output lines.
   Each line that names `libssl.so.3` needs `openssl-3` present. Each `not found`
   line must be fixed before the upgrade.
3. Take a backup check. Confirm `commons-backup-postgres.timer` and
   `commons-offsite-backup.timer` have run in the last 24 h. Do not upgrade on a
   stale backup.
4. Confirm the Nextcloud pin is still in place and that no blocking app has
   moved (`IgnorePkg`, then the weekly app compatibility check in the
   repository's Nextcloud advisory).
5. Upgrade with `sudo pacman -Syu`, run interactively. Never run `-Sy` alone.
6. After the upgrade:
   - `nodejs`: `sudo systemctl restart commons-api commons-job-worker`
     (both read `server/.env.production`).
   - `openssl`: check `ldd` on the Authelia and redis binaries as in step 2.
   - `linux`: reboot in a quiet window, then check `uname -r` and
     `systemctl --failed`. Services are `Restart=on-failure`, so most return on
     their own.
7. Verify. `systemctl --failed` is empty. `commons_systemd_failed_units` is 0.
   `/api/healthz` returns 200. A portal tile opens Nextcloud through SSO.
   `redis-cli ping` returns PONG. `journalctl -p err -b --no-pager | tail`
   shows nothing new.
8. Record the upgrade date in `/var/log/pacman.log` (automatic). Update the
   pre-upgrade record for the next maintenance window.

## Rollback

Pacman has no automatic rollback, and Arch keeps one kernel in `/boot` by
default. Before a `linux` upgrade, confirm the previous package is still in
`/var/cache/pacman/pkg/` so it can be reinstalled with `pacman -U`. For a bad
userspace upgrade, downgrade the same way, and only from a cached file that
you have checked.

# System hardening profiles

Scrubbed host hardening profiles for the Commons stack. These are templates and
verification contracts, not live secrets; render values from the deployment
environment and install with root ownership.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Profiles

| Profile | Source | Target |
|---|---|---|
| php-fpm pool | `php-fpm/nextcloud.pool.conf.tmpl` | `/etc/php-fpm.d/nextcloud.conf` |
| php-fpm modules | `php-fpm/30-nextcloud.ini` | `/etc/php-legacy/conf.d/30-nextcloud.ini` |
| Redis hardening | `redis/commons-redis.conf.tmpl` | `/etc/redis/commons.conf` |
| Kernel sysctl | `sysctl/99-commons-hardening.conf` | `/etc/sysctl.d/99-commons-hardening.conf` |
| Coredump policy | `systemd/coredump.conf.d/99-commons-hardening.conf` | `/etc/systemd/coredump.conf.d/99-commons-hardening.conf` |
| UFW verification contract | `ufw/commons-expected-rules.txt` | read by deploy verification |
| fail2ban | `fail2ban/jail.local.tmpl` | `/etc/fail2ban/jail.local` |

## Notes

- php-fpm: size `pm.max_children` against measured RSS (roughly 120 MB per
  worker with a 256 MB opcache). Keep extensions in the conf.d ini so CLI and
  FPM load identically; do not duplicate them in the pool.
- Redis: bind loopback only, require a password, keep `maxmemory` bounded, and
  disable dangerous administrative commands. Redis is a cache; do not enable
  persistence for application data.
- sysctl / coredump: disallow core dumps because process memory can contain
  secrets and mail contents; apply with `sysctl --system` and
  `systemctl daemon-reload` (reboot recommended).
- ufw: the verification contract allows loopback application deployment without
  publishing their ports. Public listeners are limited to SSH, HTTP/HTTPS and
  the Stalwart mail ports listed in the file.
- fail2ban: `backend = systemd` reads journald; `banaction = ufw` matches the
  host firewall profile. Provide operator/VPN addresses via `F2B_IGNOREIP`.

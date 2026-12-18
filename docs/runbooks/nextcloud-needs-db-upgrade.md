# NextcloudNeedsDbUpgrade / NextcloudUpgradeAutomationFailed / NextcloudUpgradeGuardStale

**These alerts mean the automation failed.** A pending Nextcloud DB migration
is normally finished within seconds by the pacman hook, or within 5 minutes by
`commons-nextcloud-upgrade-guard.timer` (see `docs/infra/nextcloud/README.md`).
If you are being paged, that did not happen.

## Symptom

`/cloud/*` returns 502. nginx logs `recv() failed (104: Connection reset by
peer) ... upstream: fastcgi://unix:/run/php-fpm-legacy/nextcloud.sock`, and
`journalctl -u php-fpm-legacy` shows a loop of `[pool nextcloud] child N exited
on signal 11 (SIGSEGV)`. The `occ` CLI still works — it is only the FPM request
path that crashes.

## First look

```bash
${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ status"
${COMMONS_HOST} "sudo journalctl -u commons-nextcloud-upgrade-guard --since '-1h' --no-pager | tail -40"
${COMMONS_HOST} "systemctl list-timers commons-nextcloud-upgrade-guard --no-pager"
```

`needsDbUpgrade: true` confirms the half-upgraded state.

## Fix

Run the same script the automation runs — it backs up before migrating:

```bash
${COMMONS_HOST} "sudo /usr/local/lib/commons/nextcloud-finish-upgrade.sh manual"
```

If it aborts, the log line says why. The two blocking cases are:

- **`pg_dump failed` / `backups missing`** — the script will not migrate
  without a backup. Fix disk space or `/home/operator/backups`, then re-run.
- **`still needsDbUpgrade after occ upgrade`** — a real migration failure. Read
  `occ upgrade`'s own output; a stuck app migration usually clears with
  `occ app:disable <app>` → `occ upgrade` → re-enable.

Manual equivalent, if you need to drive the steps yourself:

```bash
${COMMONS_HOST} "sudo -u postgres pg_dump -Fc nextcloud > /tmp/nc.dump"   # then move it to /home/operator/backups/
${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ upgrade"
${COMMONS_HOST} "sudo systemctl restart php-fpm-legacy"
```

## Verify

```bash
${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ status | grep -E 'needsDbUpgrade|maintenance'"
${COMMONS_HOST} "curl -s -o /dev/null -w '%{http_code}\n' https://${ORG_DOMAIN}/cloud/status.php"   # 200
${COMMONS_HOST} "sudo journalctl -u php-fpm-legacy --since '-5min' --no-pager | grep -c 'signal 11'"               # 0 after the restart
```

`NextcloudUpgradeGuardStale` on its own means the metric is stale, not that
Nextcloud is broken: `systemctl status commons-nextcloud-upgrade-guard.timer` and
check that node_exporter still has
`--collector.textfile.directory=/var/lib/node_exporter/textfile_collector`.

## Rollback

The pre-migration dump is in `/home/operator/backups/nextcloud-pre-upgrade-*.dump`
(last 10 kept). Restoring it means also pinning the package back to the matching
version (`pacman -U /var/cache/pacman/pkg/nextcloud-<old>.pkg.tar.zst`) —
otherwise the new code will just demand the migration again.

# Runbook: PostgresBackupStale / PostgresBackupPartial / OffsiteBackupStale

Design and paths: `docs/infra/backup/README.md`.

## PostgresBackupStale / PostgresBackupPartial

```bash
${COMMONS_HOST} "systemctl status commons-backup-postgres.timer commons-backup-postgres.service --no-pager | head -20"
${COMMONS_HOST} "sudo journalctl -u commons-backup-postgres -n 40 --no-pager -o cat | grep -E 'FAILED|ok:|done'"
```

- `FAILED: <db>`: run `sudo -u postgres pg_dump -Fc <db> > /dev/null` by hand to see the error (disk full, lock timeout, dropped DB).
- `FAILED: <service> db container not found`: the service's compose project is down or renamed (`docker ps`).
- Re-run: `sudo systemctl start commons-backup-postgres.service`. Success rewrites the metric.

## OffsiteBackupStale

```bash
${COMMONS_HOST} "sudo journalctl -u commons-offsite-backup -n 60 --no-pager -o cat | tail -30"
```

| Symptom | Cause / fix |
|---|---|
| `knownhosts: key mismatch` / `Host key verification failed` | ${ENCODER_HOST} rotated host keys or the server moved. Verify the new fingerprint out of band (${ENCODER_HOST} panel / support), then rewrite `/etc/commons-backup/known_hosts`. Never set `StrictHostKeyChecking=no`. |
| `Permission denied (publickey)` | The forced-command line in ${ENCODER_HOST} `~/.ssh/authorized_keys` was lost. Re-add it from the README. |
| `repository is already locked` | A previous run (or the workstation prune) holds the lock. If no restic is running anywhere: `restic unlock` from the workstation. |
| `flock` exits 1 immediately | The previous night's run is still going (large change set, slow uplink). Normal once. Persistent: check upload volume. |
| `no nextcloud snapshot` / `no stalwart tarball` | The 03:xx local job failed first; fix that (journalctl -u backup-nextcloud-data / backup-stalwart-mail). |
| `Fatal: wrong password` | `/etc/commons-backup/restic.pass` changed. Restore it from the workstation copy `~/.config/commons/restic-offsite.pass`. |

Re-run: `sudo systemctl start commons-offsite-backup.service` (honours the lock).
Inspect the repo from the workstation: `RESTIC_REPOSITORY=rclone:${ENCODER_HOST}:commons-restic RESTIC_PASSWORD_FILE=~/.config/commons/restic-offsite.pass restic snapshots --compact`.

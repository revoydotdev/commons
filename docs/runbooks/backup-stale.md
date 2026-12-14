# Runbook: PostgresBackupStale / PostgresBackupPartial / OffsiteBackupStale

Design and paths: `docs/infra/backup/README.md`.

## PostgresBackupStale / PostgresBackupPartial

```bash
${PLINTH_HOST} "systemctl status plinth-backup-postgres.timer plinth-backup-postgres.service --no-pager | head -20"
${PLINTH_HOST} "sudo journalctl -u plinth-backup-postgres -n 40 --no-pager -o cat | grep -E 'FAILED|ok:|done'"
```

- `FAILED: <db>`: run `sudo -u postgres pg_dump -Fc <db> > /dev/null` by hand to see the error (disk full, lock timeout, dropped DB).
- `FAILED: <service> db container not found`: the service's compose project is down or renamed (`docker ps`).
- Re-run: `sudo systemctl start plinth-backup-postgres.service`. Success rewrites the metric.

## OffsiteBackupStale

```bash
${PLINTH_HOST} "sudo journalctl -u plinth-offsite-backup -n 60 --no-pager -o cat | tail -30"
```

| Symptom | Cause / fix |
|---|---|
| `knownhosts: key mismatch` / `Host key verification failed` | ${ENCODER_HOST} rotated host keys or the server moved. Verify the new fingerprint out of band (${ENCODER_HOST} panel / support), then rewrite `/etc/plinth-backup/known_hosts`. Never set `StrictHostKeyChecking=no`. |
| `Permission denied (publickey)` | The forced-command line in ${ENCODER_HOST} `~/.ssh/authorized_keys` was lost. Re-add it from the README. |
| `repository is already locked` | A previous run (or the workstation prune) holds the lock. If no restic is running anywhere: `restic unlock` from the workstation. |
| `flock` exits 1 immediately | The previous night's run is still going (large change set, slow uplink). Normal once. Persistent: check upload volume. |
| `no nextcloud snapshot` / `no stalwart tarball` | The 03:xx local job failed first; fix that (journalctl -u backup-nextcloud-data / backup-stalwart-mail). |
| `Fatal: wrong password` | `/etc/plinth-backup/restic.pass` changed. Restore it from the workstation copy `~/.config/plinth/restic-offsite.pass`. |

Re-run: `sudo systemctl start plinth-offsite-backup.service` (honours the lock).
Inspect the repo from the workstation: `RESTIC_REPOSITORY=rclone:${ENCODER_HOST}:plinth-restic RESTIC_PASSWORD_FILE=~/.config/plinth/restic-offsite.pass restic snapshots --compact`.

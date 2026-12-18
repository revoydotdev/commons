# Commons backup and disaster recovery suite

Local backups for the Commons host plus an encrypted, deduplicated off-host
copy. Everything is parameterized through `/etc/commons/backup.env` (see
`backup.env.example`); the scripts contain no site-specific paths, hostnames,
addresses, or credentials.

The local jobs keep recent recovery points on the host. The offsite job ships
only data that cannot be rebuilt to a separate restic repository. A backup that
has never been restored is a hope, not a backup: run the
[restore verification checklist](#restore-verification-checklist) quarterly and
after any change to these scripts.

## Layout

| Path | Purpose |
| --- | --- |
| `backup-postgres.sh` | Dump every database on the local PostgreSQL cluster (`pg_dump -Fc`) plus cluster roles (`globals.sql`); optional extra compose-managed database. |
| `backup-lldap.sh` | Archive the lldap data directory as a verified tarball. |
| `backup-nextcloud-data.sh` | Maintenance-mode-safe hard-linked rsync snapshot of Nextcloud data and config. |
| `backup-stalwart-mail.sh` | Stop Stalwart briefly, tar its data directory, restart, verify archive. |
| `backup-nocodb.sh` | Gzip-compressed plain SQL dump of the NocoDB database (`DB_NAME`). |
| `backup-moodle.sh` | Optional. `pg_dump` of the Moodle database from its compose container, plus a tar of `moodledata`; one timestamped directory per run. |
| `offsite-backup.sh` | Restic files snapshot plus streamed Stalwart tar to `OFFSITE_TARGET`, with textfile metrics. |
| `systemd/commons-backup-*.service`, `.timer` | One service and timer per script. |
| `backup.env.example` | Reference configuration; copy to `/etc/commons/backup.env`. |

## Install

1. Create the configuration directory and backup environment file:

   ```sh
   install -d -m 0750 -o root -g root /etc/commons
   install -m 0600 -o root -g root deploy/backups/backup.env.example /etc/commons/backup.env
   ```

   Edit `/etc/commons/backup.env` and replace every example path, host label,
   repository URL, and credential. `OFFSITE_PASSWORD_FILE` must be a root-owned
   `0600` file containing the restic repository password.

2. Install the scripts under `/usr/local/lib/commons/` and make them executable:

   ```sh
   install -d -m 0755 /usr/local/lib/commons
   install -m 0755 deploy/backups/backup-postgres.sh \
     deploy/backups/backup-lldap.sh \
     deploy/backups/backup-nextcloud-data.sh \
     deploy/backups/backup-stalwart-mail.sh \
     deploy/backups/backup-nocodb.sh \
     deploy/backups/offsite-backup.sh \
     /usr/local/lib/commons/
   install -m 0644 deploy/backups/README.md /usr/local/lib/commons/README.md
   ```

3. Install the units and enable the timers:

   ```sh
   install -m 0644 deploy/backups/systemd/commons-backup-*.service \
     deploy/backups/systemd/commons-backup-*.timer \
     /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now \
     commons-backup-postgres.timer \
     commons-backup-nocodb.timer \
     commons-backup-lldap.timer \
     commons-backup-stalwart-mail.timer \
     commons-backup-nextcloud-data.timer \
     commons-backup-offsite.timer
   ```

   Optional, only on a host running the `learning-moodle` stack: also install
   `backup-moodle.sh` into `/usr/local/lib/commons/` and enable
   `commons-backup-moodle.timer`. Restore the `moodle.dump` and `moodledata.tar.gz`
   from the same timestamp together (`pg_restore` into an empty database, extract
   the archive into the `moodle-data` volume).

4. Run each local job once manually and check `journalctl -u
   commons-backup-<job>` before trusting the schedule:

   ```sh
   systemctl start commons-backup-postgres.service commons-backup-nocodb.service
   systemctl start commons-backup-lldap.service commons-backup-stalwart-mail.service
   systemctl start commons-backup-nextcloud-data.service
   systemctl start commons-backup-offsite.service
   ```

Components that are not deployed on a host should have their corresponding
timers disabled and their paths unset; for the offsite run, set
`OFFSITE_REQUIRE_POSTGRES`, `OFFSITE_REQUIRE_NEXTCLOUD`, or
`OFFSITE_REQUIRE_STALWART` to `0` so a missing optional snapshot is skipped
instead of failing the run.

## Default schedule

Times are in the host timezone. Adjust the timer `OnCalendar=` values if your
maintenance window differs.

| Time | Unit | Output under `BACKUP_ROOT` | Retention |
| --- | --- | --- | --- |
| 02:15 | `commons-backup-postgres.timer` | `postgres/<stamp>/` | `POSTGRES_RETENTION_DAYS` (30) |
| 02:30 | `commons-backup-nocodb.timer` | `nocodb/<DB_NAME>-<stamp>.sql.gz` | `NOCODB_RETENTION_DAYS` (60) |
| 02:45 | `commons-backup-moodle.timer` (optional) | `moodle/<stamp>/{moodle.dump,moodledata.tar.gz}` | `MOODLE_RETENTION_DAYS` (30) |
| 03:00 | `commons-backup-lldap.timer` | `lldap/lldap-<stamp>.tar.gz` | `LLDAP_RETENTION_DAYS` (60) |
| 03:10 | `commons-backup-stalwart-mail.timer` | `stalwart-mail/stalwart-mail-<stamp>.tar.gz` | `STALWART_RETENTION_DAYS` (30) |
| 03:30 | `commons-backup-nextcloud-data.timer` | `nextcloud-data/<stamp>/{data,config}` | `NEXTCLOUD_SNAPSHOT_RETENTION` (7) |
| 04:00 | `commons-backup-offsite.timer` | restic repository at `OFFSITE_TARGET` | pruned from a trusted workstation |

All scripts create `BACKUP_ROOT` and their own subdirectories with mode `0700`
and set `umask 077`, so dump files and archives are mode `0600`. The units also
set `UMask=0077` as a second line of defense.

### Nextcloud maintenance mode

`backup-nextcloud-data.sh` turns Nextcloud maintenance mode on before rsyncing
and always turns it back off in an `EXIT` trap, including on rsync failure or
signal. It snapshots into a hidden `.incomplete-*` directory and publishes the
snapshot with an atomic rename only after both data and config copy succeed, so
a failed run never counts as a restore point. Unchanged files are hard-linked
against the previous complete snapshot via `rsync --link-dest`. If maintenance
mode was already on before the run, the script leaves it on.

### Stalwart mail store

The Stalwart store is RocksDB. Tarring it live can capture an inconsistent copy
and GNU tar exits non-zero when the WAL changes mid-read. The script stops
`STALWART_SERVICE` for the duration of the tar, always restarts it on exit via
a trap if it was active, and verifies the archive with `tar -tzf` before
reporting success.

## Offsite design

- **restic** provides content-addressed chunk deduplication, compression, and
  client-side encryption. The offsite target only ever holds ciphertext.
- **Append-only credentials.** Pin the production host's SSH key or token to an
  append-only repository credential (for example an SSH `authorized_keys`
  `command="rclone serve restic --stdio --append-only <repo>",restrict` entry
  or a backend token that can create snapshots but not delete or overwrite).
  A compromised production host can add snapshots but cannot destroy its own
  history. Pruning must run from a separate trusted workstation holding the
  full repository credential.
- **Stable paths.** The newest Postgres dump directory and newest Nextcloud
  snapshot directory are bind-mounted read-only at fixed paths under
  `OFFSITE_MOUNT_DIR` inside the service's private mount namespace
  (`PrivateMounts=yes`). Stable paths let restic's parent snapshot skip
  unchanged files using metadata.
- **Stalwart streaming.** The newest Stalwart tarball is streamed through
  `zcat` into restic (`--stdin-from-command`) so restic chunks the raw tar and
  deduplicates unchanged RocksDB tables instead of re-sending gzip output.
- **Selective includes.** Sent: newest Postgres dump, newest Nextcloud snapshot
  (minus previews, caches, uploads, updater logs), lldap and NocoDB backups,
  `/etc`, `/root`, `/usr/local/{lib,bin}`, `/var/lib/commons`, selected
  application data, and any `OFFSITE_EXTRA_PATHS`. Rebuildable artifacts
  (images, build outputs, package caches, model weights, monitoring TSDB,
  previews, logs) are omitted. Add site-specific paths or excludes through the
  whitespace-separated `OFFSITE_EXTRA_PATHS` and `OFFSITE_EXTRA_EXCLUDES`
  variables.
- **Bandwidth.** `OFFSITE_LIMIT_UPLOAD` caps upload throughput in KiB/s so the
  nightly run does not saturate a shared uplink.
- **Locking.** The offsite service is wrapped in `flock -n` on
  `/run/commons-offsite.lock`, so overlapping runs exit instead of racing.

The restic repository password is unrecoverable if lost. Keep at least two
offline copies (for example, one on the host and one in a password manager)
separate from the offsite repository.

## Configuration reference

Every script sources `/etc/commons/backup.env` (or the file named by
`COMMONS_BACKUP_ENV`) after setting strict shell options and `umask 077`. The
main variables are:

| Variable | Used by | Purpose |
| --- | --- | --- |
| `BACKUP_ROOT` | all | Root for local backup subdirectories. |
| `COMMONS_HOST` | offsite | Host label stored in restic snapshot metadata. |
| `TEXTFILE_DIR` | postgres, offsite | node_exporter textfile collector directory. |
| `POSTGRES_OS_USER`, `POSTGRES_RETENTION_DAYS` | postgres, nocodb | OS user for `pg_dump`/`psql`; retention days. |
| `EXTRA_POSTGRES_COMPOSE_PROJECT`, `EXTRA_POSTGRES_COMPOSE_SERVICE`, `EXTRA_POSTGRES_DB_NAME` | postgres | Optional extra containerized Postgres database. |
| `DB_NAME`, `NOCODB_RETENTION_DAYS` | nocodb | Database name and retention days. |
| `MOODLE_COMPOSE_PROJECT`, `MOODLE_BACKUP_DATAROOT`, `MOODLE_RETENTION_DAYS` | moodle | Compose project to find the containers, whether to archive `moodledata`, retention days. |
| `LLDAP_DATA_DIR`, `LLDAP_RETENTION_DAYS` | lldap | Source directory and retention days. |
| `STALWART_DATA_DIR`, `STALWART_SERVICE`, `STALWART_RETENTION_DAYS` | stalwart | Source directory, unit, and retention days. |
| `NEXTCLOUD_DATA_DIR`, `NEXTCLOUD_CONFIG_DIR`, `NEXTCLOUD_OCC`, `NEXTCLOUD_USER`, `NEXTCLOUD_PHP_BIN`, `NEXTCLOUD_SNAPSHOT_RETENTION` | nextcloud | Paths, runtime user/php binary, and snapshot count. |
| `OFFSITE_TARGET`, `OFFSITE_PASSWORD_FILE`, `OFFSITE_CACHE_DIR`, `OFFSITE_LIMIT_UPLOAD`, `OFFSITE_MOUNT_DIR` | offsite | Restic repository and runtime settings. |
| `OFFSITE_RCLONE_PROGRAM`, `OFFSITE_RCLONE_ARGS` | offsite | Optional custom rclone/SSH transport. |
| `OFFSITE_REQUIRE_*`, `OFFSITE_EXTRA_PATHS`, `OFFSITE_EXTRA_EXCLUDES` | offsite | Required-component policy, extra includes and excludes. |

## Monitoring

The postgres and offsite scripts write Prometheus textfile metrics (atomic
temp-file + rename, mode `0644`) into `TEXTFILE_DIR`:

- `commons_backup_postgres_databases_ok`
- `commons_backup_postgres_failures`
- `commons_backup_postgres_bytes`
- `commons_backup_postgres_last_success_timestamp_seconds`
- `commons_backup_moodle_failures`
- `commons_backup_moodle_last_success_timestamp_seconds`
- `commons_backup_offsite_failures`
- `commons_backup_offsite_added_bytes`
- `commons_backup_offsite_duration_seconds`
- `commons_backup_offsite_last_success_timestamp_seconds`

A failed run keeps the previous `last_success_timestamp_seconds` value so a
staleness alert measures time since the last good run, not the last attempt.
Useful alerts include a stale postgres timestamp (for example older than 26h), a
nonzero failure count, and a stale offsite timestamp (for example older than
36h). The local lldap, Stalwart, Nextcloud-data, and NocoDB jobs report failures
through `systemctl` unit state; add freshness probes if you want matching alerts
for those jobs.

## Restore verification checklist

Run this drill quarterly and after any change to backup scripts or timers. Do
it on a scratch host or scratch databases/schemas only; live data is read-only.
Never point `dropdb`/`drop` at a production database name. Record the date,
operator, dump stamp, wall-clock restore time, and result for each step.

### 0. Preconditions and inventory

- [ ] `BACKUP_ROOT` has a fresh snapshot from each enabled local job; latest
      runs exited zero (`systemctl status 'commons-backup-*'` and
      `journalctl -u commons-backup-*`).
- [ ] `/etc/commons/backup.env` and `OFFSITE_PASSWORD_FILE` are present with mode
      `0600` and are readable by root.
- [ ] Confirm backup directories are `0700` and backup files are `0600`; no
      world-readable copy exists. Test with an unprivileged account (`test -r`
      must fail), not by opening the archive.
- [ ] Pick a restore stamp and confirm free space for scratch restores on the
      restore target:

  ```sh
  export BACKUP_ENV=/etc/commons/backup.env
  . "$BACKUP_ENV"
  PG_STAMP=$(ls -1 "$BACKUP_ROOT/postgres" | sort | tail -n 1)
  ls -l "$BACKUP_ROOT/postgres/$PG_STAMP"
  df -h /tmp /var/lib
  ```

### 1. PostgreSQL restore

- [ ] Create a uniquely named scratch database, for example
      `commons_restore_drill_$(date +%Y%m%d)`.
- [ ] On a fresh cluster, restore roles first from `globals.sql`; on a live
      cluster, skip role restore and use `--no-owner --no-acl` for the scratch
      database.
- [ ] Restore a dump and record wall time:

  ```sh
  DB=commons_restore_drill_$(date +%Y%m%d)
  sudo -u postgres createdb "$DB"
  time sudo -u postgres pg_restore --no-owner --no-acl \
    -d "$DB" "$BACKUP_ROOT/postgres/$PG_STAMP/<database>.dump"
  ```

- [ ] Pass criteria: `pg_restore` exits 0 (or only warns about missing roles
      under `--no-owner`); there are no `error:` lines; schema table count
      matches production; row counts for key tables match production within
      expected growth since the dump time.
- [ ] Repeat the restore check for the NocoDB database (`DB_NAME`) if it is
      restored separately, or use the plain SQL dump via `gunzip -c
      "$BACKUP_ROOT/nocodb/$DB_NAME-<stamp>.sql.gz" | psql -d <scratch_db>`.

### 2. Offsite restic restore

- [ ] From a trusted workstation with the full repository credential:

  ```sh
  export RESTIC_REPOSITORY="<OFFSITE_TARGET>"
  export RESTIC_PASSWORD_FILE="<path to full-access restic password>"
  restic snapshots --compact | tail -n 15
  restic check --read-data-subset 2%
  ```

- [ ] Restore the latest files snapshot into a scratch directory:

  ```sh
  S=$(restic snapshots --tag files --latest 1 --json \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["short_id"])')
  mkdir -p /tmp/commons-restore-drill
  time restic restore "$S" --target /tmp/commons-restore-drill \
    --include "$OFFSITE_MOUNT_DIR/postgres" --include "$OFFSITE_MOUNT_DIR/nextcloud"
  ```

- [ ] Compare the restored newest Postgres dump checksum with the on-host dump
      checksum (`sha256sum`); they must match.
- [ ] `pg_restore --list <restored dump> | head` parses without errors.
- [ ] Restore the latest Stalwart snapshot (`restic dump <id> stalwart-mail.tar
      | tar -t | head`) and confirm it lists the mail store tree.
- [ ] Pass criteria: repository check reports no errors; checksum matches;
      both archives parse.

### 3. lldap restore

- [ ] Extract the newest lldap archive to a scratch directory and verify the
      SQLite database is readable:

  ```sh
  DRILL=/tmp/commons-lldap-drill
  mkdir -p "$DRILL"
  tar -xzf "$BACKUP_ROOT/lldap/lldap-<stamp>.tar.gz" -C "$DRILL"
  sqlite3 "$DRILL/lldap/data/users.db" \
    'select count(*) from users; select count(*) from groups;'
  ```

- [ ] Pass criteria: archive extracts cleanly, both counts are nonzero and
      consistent with the live directory, and the lldap config files are
      present in the extracted tree.
- [ ] Optionally start a scratch lldap instance against the extracted data and
      confirm an LDAP bind/search succeeds.

### 4. Stalwart mail restore

- [ ] Extract the newest tarball to a scratch directory and verify it is a
      valid tar:

  ```sh
  DRILL=/tmp/commons-stalwart-drill
  mkdir -p "$DRILL"
  tar -xzf "$BACKUP_ROOT/stalwart-mail/stalwart-mail-<stamp>.tar.gz" -C "$DRILL"
  find "$DRILL" -maxdepth 3 -type f | head
  ```

- [ ] Pass criteria: archive extracts cleanly and contains the Stalwart
      store/config; RocksDB files are present. Do not start the production
      service on the extracted copy; if validating with a scratch instance, use
      isolated ports and data directory.

### 5. Nextcloud data restore

- [ ] Inspect the newest snapshot and verify structure:

  ```sh
  L=$(ls -1 "$BACKUP_ROOT/nextcloud-data" | sort | tail -n 1)
  ls "$BACKUP_ROOT/nextcloud-data/$L"
  grep -c . "$BACKUP_ROOT/nextcloud-data/$L/config/config.php"
  ```

- [ ] Pass criteria: `data` and `config` exist, `config.php` is non-empty, and
      a spot file chosen from a user directory has the same `sha256sum` in the
      snapshot as under `NEXTCLOUD_DATA_DIR` (hard-linked or unchanged files
      must be identical).
- [ ] Confirm maintenance mode is off after backups (`occ status` reports
      `maintenanceMode: false`); if the script failed, verify the trap disabled
      it before resuming normal service.

### 6. NocoDB restore

- [ ] Restore the newest `nocodb/$DB_NAME-*.sql.gz` into a scratch database:

  ```sh
  DB=commons_nocodb_restore_drill_$(date +%Y%m%d)
  sudo -u postgres createdb "$DB"
  gzip -t "$BACKUP_ROOT/nocodb/$DB_NAME-<stamp>.sql.gz"
  gunzip -c "$BACKUP_ROOT/nocodb/$DB_NAME-<stamp>.sql.gz" \
    | sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DB"
  ```

- [ ] Pass criteria: `gzip -t` succeeds, restore exits 0, and table/row counts
      are plausible against production.

### 7. Cleanup and recording

- [ ] Drop only scratch databases whose names start with the drill prefix
      (`commons_restore_drill_` / `commons_nocodb_restore_drill_`), remove scratch
      directories under `/tmp`, and verify no drill databases remain:

  ```sh
  sudo -u postgres psql -Atc \
    "select datname from pg_database where datname like 'commons_%_restore_drill_%'"
  ```

- [ ] Record the drill in the table below, including failures and remediations.

| Date | Operator | Dump/snapshot stamp | Postgres wall time | Postgres rows OK | Offsite sha256 OK | lldap OK | Stalwart OK | Nextcloud OK | NocoDB OK | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | | | |

If a step fails midway, the cleanup section is the rollback: scratch targets
are the only things written, and live production data is never modified.

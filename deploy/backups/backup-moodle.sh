#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly Moodle backup for the learning-moodle plugin's compose stack.
#   moodle/<stamp>/moodle.dump          pg_dump -Fc of the Moodle database (always)
#   moodle/<stamp>/moodledata.tar.gz    uploaded files and H5P packages (when MOODLE_BACKUP_DATAROOT=1)
# The database dump is taken first: Moodle's file store is content-addressed and only grows,
# so every file the dump refers to is still there when the files are archived afterwards.
# Restore both from the same <stamp>. Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
set -euo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-moodle: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${MOODLE_COMPOSE_PROJECT:=commons-learning}"
: "${MOODLE_BACKUP_DATAROOT:=1}"
: "${MOODLE_RETENTION_DAYS:=30}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"

STAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_ROOT/moodle/$STAMP"
install -d -m 700 "$BACKUP_ROOT" "$BACKUP_ROOT/moodle" "$DEST"
trap 'rm -f "$DEST"/*.partial' EXIT

cid_of() {
  docker ps -q \
    --filter "label=com.docker.compose.project=${MOODLE_COMPOSE_PROJECT}" \
    --filter "label=com.docker.compose.service=$1" | head -n 1
}
failed=0

db=$(cid_of db)
if [[ -z "$db" ]]; then
  echo "FAILED: Moodle db container not found (project ${MOODLE_COMPOSE_PROJECT})" >&2
  failed=$((failed + 1))
elif docker exec "$db" sh -c 'pg_dump -U "$POSTGRES_USER" -Fc -Z 6 "$POSTGRES_DB"' > "$DEST/moodle.dump.partial" \
     && [[ -s "$DEST/moodle.dump.partial" ]]; then
  mv "$DEST/moodle.dump.partial" "$DEST/moodle.dump"
  echo "ok: moodle.dump ($(du -h "$DEST/moodle.dump" | cut -f1))"
else
  echo "FAILED: pg_dump of the Moodle database" >&2
  failed=$((failed + 1))
fi

if [[ "$MOODLE_BACKUP_DATAROOT" == 1 ]]; then
  web=$(cid_of web)
  if [[ -z "$web" ]]; then
    echo "FAILED: Moodle web container not found" >&2
    failed=$((failed + 1))
  elif docker exec "$web" tar -C /var/www/moodledata --exclude=./cache --exclude=./localcache \
         --exclude=./sessions --exclude=./temp --exclude=./trashdir --exclude=./lock -czf - . \
         > "$DEST/moodledata.tar.gz.partial" && gzip -t "$DEST/moodledata.tar.gz.partial"; then
    mv "$DEST/moodledata.tar.gz.partial" "$DEST/moodledata.tar.gz"
    echo "ok: moodledata.tar.gz ($(du -h "$DEST/moodledata.tar.gz" | cut -f1))"
  else
    echo "FAILED: moodledata archive" >&2
    failed=$((failed + 1))
  fi
fi

find "$BACKUP_ROOT/moodle" -mindepth 1 -maxdepth 1 -type d -name '2*' \
  -mtime +"$MOODLE_RETENTION_DAYS" ! -path "$DEST" -exec rm -rf -- {} +

TEXTFILE="$TEXTFILE_DIR/commons_backup_moodle.prom"
prev_ok=$(grep -h '^commons_backup_moodle_last_success_timestamp_seconds ' "$TEXTFILE" 2>/dev/null | awk '{print $2}' | tail -n 1 || true)
if install -d -m 755 "$TEXTFILE_DIR" 2>/dev/null; then
  {
    echo "# HELP commons_backup_moodle_failures Parts of the last Moodle backup that failed."
    echo "# TYPE commons_backup_moodle_failures gauge"
    echo "commons_backup_moodle_failures $failed"
    echo "# HELP commons_backup_moodle_last_success_timestamp_seconds Last fully successful Moodle backup."
    echo "# TYPE commons_backup_moodle_last_success_timestamp_seconds gauge"
    if [[ $failed -eq 0 ]]; then
      echo "commons_backup_moodle_last_success_timestamp_seconds $(date +%s)"
    elif [[ -n "$prev_ok" ]]; then
      echo "commons_backup_moodle_last_success_timestamp_seconds $prev_ok"
    fi
  } > "$TEXTFILE.$$" && mv "$TEXTFILE.$$" "$TEXTFILE" && chmod 644 "$TEXTFILE"
fi

if [[ $failed -ne 0 ]]; then
  rmdir "$DEST" 2>/dev/null || true
  exit 1
fi
echo "$(date -Is): Moodle backup completed: $DEST"

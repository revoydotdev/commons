#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly NocoDB database dump (plain SQL, gzip-compressed).
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
# Output: ${BACKUP_ROOT}/nocodb/<DB_NAME>-<stamp>.sql.gz, mode 0600.
set -euo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-nocodb: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${DB_NAME:=nocodb}"
: "${POSTGRES_OS_USER:=postgres}"
: "${NOCODB_RETENTION_DAYS:=60}"

BACKUP_DIR="$BACKUP_ROOT/nocodb"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_FILE="$BACKUP_DIR/$DB_NAME-$TIMESTAMP.sql"
GZIP_FILE="$BACKUP_FILE.gz"
PARTIAL="$GZIP_FILE.partial"

install -d -m 700 "$BACKUP_ROOT" "$BACKUP_DIR"
chmod 700 "$BACKUP_ROOT" "$BACKUP_DIR"

trap 'rm -f "$PARTIAL"' EXIT

if ! runuser -u "$POSTGRES_OS_USER" -- pg_dump "$DB_NAME" | gzip -9 > "$PARTIAL"; then
  echo "commons-backup-nocodb: pg_dump failed for database $DB_NAME" >&2
  exit 1
fi
if [[ ! -s "$PARTIAL" ]] || ! gzip -t "$PARTIAL"; then
  echo "commons-backup-nocodb: compressed dump is empty or invalid" >&2
  exit 1
fi

mv "$PARTIAL" "$GZIP_FILE"
chmod 600 "$GZIP_FILE"
trap - EXIT

find "$BACKUP_DIR" -type f \( -name "*.sql.gz" -o -name "*.sql.gz.partial" \) \
  -mtime +"$NOCODB_RETENTION_DAYS" -delete

echo "$(date -Is): Backup completed: ${GZIP_FILE} ($(du -h "$GZIP_FILE" | cut -f1))"

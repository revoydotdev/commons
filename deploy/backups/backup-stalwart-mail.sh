#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly Stalwart mail store backup.
#
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
# The store is RocksDB: tarring it live gives an inconsistent copy and GNU tar
# exits 1 when the WAL changes mid-read. Stalwart is stopped for the duration
# of the tar; senders retry SMTP, and the trap restarts it on any exit path.
# Output: ${BACKUP_ROOT}/stalwart-mail/stalwart-mail-<stamp>.tar.gz, mode 0600.
set -euo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-stalwart-mail: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${STALWART_DATA_DIR:=/var/lib/stalwart-mail}"
: "${STALWART_SERVICE:=stalwart-mail.service}"
: "${STALWART_RETENTION_DAYS:=30}"

BACKUP_DIR="$BACKUP_ROOT/stalwart-mail"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_FILE="$BACKUP_DIR/stalwart-mail-$TIMESTAMP.tar.gz"
PARTIAL="$BACKUP_FILE.partial"

if [[ ! -d "$STALWART_DATA_DIR" ]]; then
  echo "commons-backup-stalwart-mail: data directory not found: $STALWART_DATA_DIR" >&2
  exit 1
fi

install -d -m 700 "$BACKUP_ROOT" "$BACKUP_DIR"
chmod 700 "$BACKUP_ROOT" "$BACKUP_DIR"

was_active=0
if systemctl is-active --quiet "$STALWART_SERVICE"; then
  was_active=1
fi

cleanup() {
  local rc=$?
  set +e
  rm -f "$PARTIAL"
  if [[ "$was_active" -eq 1 ]] && ! systemctl is-active --quiet "$STALWART_SERVICE"; then
    systemctl start "$STALWART_SERVICE" || \
      echo "commons-backup-stalwart-mail: FAILED to restart $STALWART_SERVICE" >&2
  fi
  exit "$rc"
}
trap cleanup EXIT

if [[ "$was_active" -eq 1 ]]; then
  systemctl stop "$STALWART_SERVICE"
fi

tar -czf "$PARTIAL" -C "$(dirname "$STALWART_DATA_DIR")" "$(basename "$STALWART_DATA_DIR")"
mv "$PARTIAL" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"

if [[ "$was_active" -eq 1 ]]; then
  systemctl start "$STALWART_SERVICE"
fi

# Prove the archive reads back before counting the run as good.
tar -tzf "$BACKUP_FILE" > /dev/null

find "$BACKUP_DIR" -type f \( -name "*.tar.gz" -o -name "*.tar.gz.partial" \) \
  -mtime +"$STALWART_RETENTION_DAYS" -delete

echo "$(date -Is): Backup completed: ${BACKUP_FILE} ($(du -h "$BACKUP_FILE" | cut -f1))"

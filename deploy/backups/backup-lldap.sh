#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly archive of the lldap data directory (SQLite database + config).
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
# Output: ${BACKUP_ROOT}/lldap/lldap-<stamp>.tar.gz, mode 0600, directory 0700.
set -euo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-lldap: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${LLDAP_DATA_DIR:=/var/lib/lldap}"
: "${LLDAP_RETENTION_DAYS:=60}"

BACKUP_DIR="$BACKUP_ROOT/lldap"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_FILE="$BACKUP_DIR/lldap-$TIMESTAMP.tar.gz"
PARTIAL="$BACKUP_FILE.partial"

if [[ ! -d "$LLDAP_DATA_DIR" ]]; then
  echo "commons-backup-lldap: data directory not found: $LLDAP_DATA_DIR" >&2
  exit 1
fi

install -d -m 700 "$BACKUP_ROOT" "$BACKUP_DIR"
chmod 700 "$BACKUP_ROOT" "$BACKUP_DIR"

trap 'rm -f "$PARTIAL"' EXIT

tar -czf "$PARTIAL" -C "$(dirname "$LLDAP_DATA_DIR")" "$(basename "$LLDAP_DATA_DIR")"
tar -tzf "$PARTIAL" > /dev/null
mv "$PARTIAL" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"
trap - EXIT

find "$BACKUP_DIR" -type f \( -name "lldap-*.tar.gz" -o -name "*.partial" \) \
  -mtime +"$LLDAP_RETENTION_DAYS" -delete

echo "$(date -Is): Backup completed: ${BACKUP_FILE} ($(du -h "$BACKUP_FILE" | cut -f1))"

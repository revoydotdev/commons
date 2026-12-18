#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly Nextcloud data + config snapshot with maintenance-mode safety.
#
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
# Snapshots are hard-linked against the previous snapshot with rsync
# --link-dest so unchanged files cost no extra space. Nextcloud is put into
# maintenance mode for the copy; an EXIT trap always turns it back off and
# removes any incomplete snapshot. If maintenance mode was already on before
# the run, it is left on.
#
# Output: ${BACKUP_ROOT}/nextcloud-data/<stamp>/{data,config}
set -euo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-nextcloud-data: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${NEXTCLOUD_DATA_DIR:=/var/lib/nextcloud/data}"
: "${NEXTCLOUD_CONFIG_DIR:=/etc/webapps/nextcloud/config}"
: "${NEXTCLOUD_OCC:=/usr/share/webapps/nextcloud/occ}"
: "${NEXTCLOUD_USER:=nextcloud}"
: "${NEXTCLOUD_PHP_BIN:=php}"
: "${NEXTCLOUD_SNAPSHOT_RETENTION:=7}"

if ! [[ "$NEXTCLOUD_SNAPSHOT_RETENTION" =~ ^[0-9]+$ ]] || [[ "$NEXTCLOUD_SNAPSHOT_RETENTION" -lt 1 ]]; then
  echo "commons-backup-nextcloud-data: NEXTCLOUD_SNAPSHOT_RETENTION must be a positive integer" >&2
  exit 1
fi

if [[ ! -d "$NEXTCLOUD_DATA_DIR" ]]; then
  echo "commons-backup-nextcloud-data: data directory not found: $NEXTCLOUD_DATA_DIR" >&2
  exit 1
fi
if [[ ! -f "$NEXTCLOUD_OCC" ]]; then
  echo "commons-backup-nextcloud-data: occ not found: $NEXTCLOUD_OCC" >&2
  exit 1
fi
if ! PHP_BIN=$(command -v "$NEXTCLOUD_PHP_BIN"); then
  echo "commons-backup-nextcloud-data: PHP binary not found: $NEXTCLOUD_PHP_BIN" >&2
  exit 1
fi

log() { echo "$(date -Is) $*"; }

OCC=(runuser -u "$NEXTCLOUD_USER" -- "$PHP_BIN" "$NEXTCLOUD_OCC")

# Returns "on", "off", or "unknown" without tripping set -e.
get_maintenance_mode() {
  local json
  if ! json=$("${OCC[@]}" status --output=json 2>/dev/null); then
    echo unknown
    return 0
  fi
  python3 -c 'import json,sys
try:
    data = json.load(sys.stdin)
    print("on" if data.get("maintenanceMode") else "off")
except Exception:
    print("unknown")' <<< "$json" 2>/dev/null || echo unknown
}

BACKUP_DIR="$BACKUP_ROOT/nextcloud-data"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_DIR/$TIMESTAMP"
WORK="$BACKUP_DIR/.incomplete-$TIMESTAMP"

install -d -m 700 "$BACKUP_ROOT" "$BACKUP_DIR"
chmod 700 "$BACKUP_ROOT" "$BACKUP_DIR"

maint_started=0
maintenance_was_on=$(get_maintenance_mode || true)

cleanup() {
  local rc=$?
  set +e
  if [[ "$maint_started" -eq 1 ]]; then
    "${OCC[@]}" maintenance:mode --off >/dev/null 2>&1 || \
      log "WARNING: failed to disable Nextcloud maintenance mode"
  fi
  if [[ -n "${WORK:-}" && -d "${WORK:-}" ]]; then
    rm -rf -- "$WORK"
  fi
  exit "$rc"
}
trap cleanup EXIT

if [[ "$maintenance_was_on" == "on" ]]; then
  log "Nextcloud maintenance mode already on; leaving it on"
else
  log "Enabling Nextcloud maintenance mode"
  "${OCC[@]}" maintenance:mode --on
  maint_started=1
fi

# Hard-link unchanged files to the newest complete snapshot.
PREV=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '2*' ! -name '.*' 2>/dev/null \
  | sort | tail -n 1 || true)
LINK_DEST=()
if [[ -n "$PREV" && -d "$PREV/data" ]]; then
  LINK_DEST=(--link-dest="$PREV/data")
fi

log "Starting Nextcloud data backup to $DEST (link-dest: ${PREV:-none})"
install -d -m 700 "$WORK"
rsync -aH --numeric-ids --delete "${LINK_DEST[@]}" "$NEXTCLOUD_DATA_DIR"/ "$WORK/data"/

if [[ -d "$NEXTCLOUD_CONFIG_DIR" ]]; then
  rsync -aH --numeric-ids "$NEXTCLOUD_CONFIG_DIR"/ "$WORK/config"/
else
  log "WARNING: Nextcloud config directory not found: $NEXTCLOUD_CONFIG_DIR"
fi

# Publishing the snapshot and leaving maintenance mode are separate steps so a
# failed rsync never becomes a visible snapshot.
mv "$WORK" "$DEST"

log "Disabling Nextcloud maintenance mode"
"${OCC[@]}" maintenance:mode --off
maint_started=0

# Retention: keep the newest N complete snapshots only.
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '2*' ! -name '.*' -printf '%f\n' \
  | sort -r | tail -n +$((NEXTCLOUD_SNAPSHOT_RETENTION + 1)) \
  | while IFS= read -r old; do
      [[ -n "$old" ]] && rm -rf -- "${BACKUP_DIR:?}/${old:?}"
    done

log "Backup completed: $DEST ($(du -sh "$DEST" | cut -f1); total $(du -sh "$BACKUP_DIR" | cut -f1))"

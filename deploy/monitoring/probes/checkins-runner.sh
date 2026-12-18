#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
# ──────────────────────────────────────────────────────────────────────
# Commons check-ins — post recurring check-in reminders to Talk rooms
#
# Reads the configured schedule + targets from COMMONS_CHECKINS_CONFIG
# (default /etc/commons/checkins/config.sh). Called by a systemd timer every
# minute. Checks if any configured cron expression matches NOW and fires
# those.
#
# Depends on: curl, date, Nextcloud Talk API
# ──────────────────────────────────────────────────────────────────────
set -euo pipefail

if [[ -r /etc/commons/commons.env ]]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/commons/commons.env
  set +a
fi

: "${ORG_DOMAIN:=example.org}"
: "${COMMONS_ROOT:=/opt/commons}"

CONFIG="${COMMONS_CHECKINS_CONFIG:-/etc/commons/checkins/config.sh}"
NC_URL="${COMMONS_NEXTCLOUD_URL:-https://${ORG_DOMAIN}/cloud}"
CREDS_FILE="${COMMONS_CHECKINS_CREDS:-/etc/commons/checkins/api-creds}"
LAST_RUN_DIR="${COMMONS_CHECKINS_STATE_DIR:-/var/lib/commons/checkins}"
LOG="${COMMONS_CHECKINS_LOG:-/var/log/commons-checkins.log}"

[[ -f "$CONFIG" ]] || { echo "$(date -Is) No config at $CONFIG" >> "$LOG"; exit 0; }
# shellcheck disable=SC1090
source "$CONFIG"

[[ -r "$CREDS_FILE" ]] || { echo "$(date -Is) FATAL: no readable $CREDS_FILE" >> "$LOG"; exit 1; }
API_CREDS="$(cat "$CREDS_FILE")"

mkdir -p "$LAST_RUN_DIR" 2>/dev/null || true

NOW_DOW=$(date +%u)   # 1=Mon..7=Sun
NOW_HOUR=$(date +%H)
NOW_MIN=$(date +%M)
NOW_DOM=$(date +%d)

post_to_talk() {
  local token="$1" message="$2"
  curl -sS -u "$API_CREDS" -X POST \
    -H 'OCS-APIRequest: true' -H 'Content-Type: application/json' -H 'Accept: application/json' \
    -d "{\"message\":\"$message\"}" \
    "${NC_URL}/ocs/v2.php/apps/spreed/api/v1/chat/${token}" \
    -o /dev/null -w "%{http_code}" 2>/dev/null
}

# Config defines CHECKINS array — each entry: "cron_min cron_hour cron_dow talk_token form_hash message"
# Example:
#   CHECKINS=(
#     "0 14 5 example-room-token example-form-hash It's check-in time! Fill out your weekly status:"
#   )
# cron_dow: 1=Mon..5=Fri..7=Sun, * for any

for entry in "${CHECKINS[@]:-}"; do
  [[ -z "$entry" ]] && continue
  read -r C_MIN C_HOUR C_DOW TOKEN FORM_HASH MSG_PREFIX <<< "$entry"

  # Match current time against cron fields
  [[ "$C_MIN"  != "*" && "$C_MIN"  != "$NOW_MIN"  ]] && continue
  [[ "$C_HOUR" != "*" && "$C_HOUR" != "$NOW_HOUR" ]] && continue
  [[ "$C_DOW"  != "*" && "$C_DOW"  != "$NOW_DOW"  ]] && continue

  # Deduplicate: don't fire twice in the same minute
  LOCK_KEY="${TOKEN}_${C_MIN}_${C_HOUR}_${C_DOW}_$(date +%Y%m%d%H%M)"
  LOCK_FILE="${LAST_RUN_DIR}/${LOCK_KEY}"
  [[ -f "$LOCK_FILE" ]] && continue
  touch "$LOCK_FILE"

  FORM_URL="${NC_URL}/apps/forms/${FORM_HASH}"
  MESSAGE="${MSG_PREFIX} ${FORM_URL}"

  STATUS=$(post_to_talk "$TOKEN" "$MESSAGE")
  echo "$(date -Is) Posted to $TOKEN (form $FORM_HASH): HTTP $STATUS" >> "$LOG"
done

# Clean lock files older than 1 day
find "$LAST_RUN_DIR" -type f -mmin +1440 -delete 2>/dev/null || true

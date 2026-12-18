#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# commons-alert-watcher.sh — polls a remote Alertmanager for a target alert and
# fires desktop notifications via notify-send on state transitions.
#
# Runs as a one-shot systemd service triggered every 60s by a .timer unit.
# State is persisted in XDG_RUNTIME_DIR so it survives service restarts but
# clears on logout/reboot (appropriate for alert state).
#
# Required environment:
#   COMMONS_ALERTMANAGER_SSH_HOST  monitoring host reachable over SSH key auth
# Optional environment:
#   COMMONS_ALERTMANAGER_SSH_USER  SSH login user (default: current user)
#   COMMONS_ALERTMANAGER_SSH_PORT  SSH port (default: 22)
#   COMMONS_ALERTMANAGER_API_URL   Alertmanager URL queried on the remote host
#   COMMONS_WATCH_ALERT            alertname to watch (default: BlackboxProbeFailing)
#
# Dependencies: ssh (key auth, no passphrase), jq, notify-send

set -euo pipefail

# ── config ──────────────────────────────────────────────────────────────────
readonly HOST="${COMMONS_ALERTMANAGER_SSH_HOST:-}"
readonly SSH_USER="${COMMONS_ALERTMANAGER_SSH_USER:-$(id -un)}"
readonly SSH_PORT="${COMMONS_ALERTMANAGER_SSH_PORT:-22}"
readonly SSH_OPTS=(
    -o ConnectTimeout=8
    -o BatchMode=yes
    -o StrictHostKeyChecking=yes
    -o ServerAliveInterval=5
    -o ServerAliveCountMax=1
)
readonly ALERTMANAGER_API="${COMMONS_ALERTMANAGER_API_URL:-http://127.0.0.1:9093/api/v2/alerts}"
readonly TARGET_ALERT="${COMMONS_WATCH_ALERT:-BlackboxProbeFailing}"

# State file lives in the runtime dir (tmpfs, cleared on logout)
readonly STATE_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/commons-alert-watcher"
readonly STATE_FILE="${STATE_DIR}/state"
readonly LOG_FILE="${STATE_DIR}/watcher.log"

# notify-send app-name (appears in dunst/mako)
readonly APP_NAME="Commons Monitor"

# ── helpers ─────────────────────────────────────────────────────────────────
log() { echo "$(date -Iseconds) $*" >> "$LOG_FILE"; }

notify_firing() {
    local instance="$1" summary="$2"
    DISPLAY="${DISPLAY:-:0}" \
    DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}" \
        notify-send \
            --urgency=critical \
            --expire-time=0 \
            --app-name="$APP_NAME" \
            "COMMONS CRIT: ${TARGET_ALERT}" \
            "${instance}: ${summary}"
}

notify_resolved() {
    local instance="$1"
    DISPLAY="${DISPLAY:-:0}" \
    DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}" \
        notify-send \
            --urgency=normal \
            --expire-time=10000 \
            --app-name="$APP_NAME" \
            "COMMONS RESOLVED: ${TARGET_ALERT}" \
            "${instance}: probe is passing again"
}

# ── main ────────────────────────────────────────────────────────────────────
mkdir -p "$STATE_DIR"

if [[ -z "$HOST" ]]; then
    log "WARN: COMMONS_ALERTMANAGER_SSH_HOST is not set — skipping this poll cycle"
    exit 0
fi

# Query alertmanager via SSH; pipe through jq locally.
# Extracts a newline-delimited list of firing instances for the target alert.
# Returns empty string if none firing or on SSH/query failure.
raw_json=$(ssh -p "$SSH_PORT" "${SSH_OPTS[@]}" "${SSH_USER}@${HOST}" \
    "curl -sf '${ALERTMANAGER_API}?filter=alertname%3D${TARGET_ALERT}'" 2>/dev/null) || {
    log "WARN: SSH or alertmanager query failed — skipping this poll cycle"
    exit 0
}

# Parse: collect "instance<TAB>summary" pairs for our alert that are firing.
firing_now=$(echo "$raw_json" | jq -r --arg name "$TARGET_ALERT" '
    .[] |
    select(.labels.alertname == $name) |
    select(.status.state == "active") |
    "\(.labels.instance // "unknown")\t\(.annotations.summary // "probe failing")"
') || {
    log "WARN: jq parse failed — skipping this poll cycle"
    exit 0
}

# Load previous state: set of instance keys that were firing last cycle
declare -A prev_firing=()
if [[ -f "$STATE_FILE" ]]; then
    while IFS= read -r line; do
        [[ -n "$line" ]] && prev_firing["$line"]=1
    done < "$STATE_FILE"
fi

# Build current firing set and send notifications
declare -A curr_firing=()
while IFS=$'\t' read -r instance summary; do
    [[ -z "$instance" ]] && continue
    curr_firing["$instance"]=1
    if [[ -z "${prev_firing[$instance]+set}" ]]; then
        log "FIRING: $instance — $summary"
        notify_firing "$instance" "$summary"
    fi
done <<< "$firing_now"

# Detect resolutions: was firing, now absent
for instance in "${!prev_firing[@]}"; do
    if [[ -z "${curr_firing[$instance]+set}" ]]; then
        log "RESOLVED: $instance"
        notify_resolved "$instance"
    fi
done

# Persist current state
if [[ ${#curr_firing[@]} -gt 0 ]]; then
    printf '%s\n' "${!curr_firing[@]}" > "$STATE_FILE"
else
    : > "$STATE_FILE"
fi

log "OK: poll complete — ${#curr_firing[@]} firing instance(s)"

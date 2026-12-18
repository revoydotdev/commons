#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# spool-runner.sh - drain the Commons project-creation request spool.
#
# Invoked by commons-project-create-runner.service as the nextcloud user. Each
# file in $COMMONS_SPOOL_ROOT/requests is processed once and moved to done/ or
# failed/ so a broken request cannot retrigger the path unit forever.
#
# Request file format (blank lines and lines starting with # are ignored):
#   NAME
#   SLUG
#   GROUP_LIST
# Key/value form is also accepted:
#   name=Project Name
#   slug=project-name
#   groups=proj-project-name,org-members

set -euo pipefail
export LC_ALL=C
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SPOOL_ROOT="${COMMONS_SPOOL_ROOT:-/var/spool/commons-project-create}"
REQUEST_DIR="$SPOOL_ROOT/requests"
PROCESSING_DIR="$SPOOL_ROOT/processing"
DONE_DIR="$SPOOL_ROOT/done"
FAILED_DIR="$SPOOL_ROOT/failed"
CREATE_PROJECT="${COMMONS_CREATE_PROJECT_SCRIPT:-$SCRIPT_DIR/create-project.sh}"

[[ -x "$CREATE_PROJECT" ]] || {
    echo "spool-runner: ERROR: create-project.sh not executable: $CREATE_PROJECT" >&2
    exit 70
}

mkdir -p "$REQUEST_DIR" "$PROCESSING_DIR" "$DONE_DIR" "$FAILED_DIR"

exec 9>"$SPOOL_ROOT/.runner.lock"
if ! flock -n 9; then
    echo "spool-runner: another runner holds the lock; exiting"
    exit 0
fi

parse_request() {
    local file="$1"
    local line trimmed
    local pos=0 kv_seen=0
    REQ_NAME=""
    REQ_SLUG=""
    REQ_GROUPS=""
    while IFS= read -r line || [[ -n "$line" ]]; do
        trimmed="${line#"${line%%[![:space:]]*}"}"
        trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
        [[ -z "$trimmed" || "$trimmed" == \#* ]] && continue
        case "$trimmed" in
            name=*)
                (( pos == 0 )) || { echo "spool-runner: ERROR: cannot mix positional and key/value lines in $file" >&2; return 1; }
                kv_seen=1
                REQ_NAME="${trimmed#name=}"
                ;;
            slug=*)
                (( pos == 0 )) || { echo "spool-runner: ERROR: cannot mix positional and key/value lines in $file" >&2; return 1; }
                kv_seen=1
                REQ_SLUG="${trimmed#slug=}"
                ;;
            groups=*)
                (( pos == 0 )) || { echo "spool-runner: ERROR: cannot mix positional and key/value lines in $file" >&2; return 1; }
                kv_seen=1
                REQ_GROUPS="${trimmed#groups=}"
                ;;
            *=*)
                echo "spool-runner: ERROR: unknown key in request file $file: ${trimmed%%=*}" >&2
                return 1
                ;;
            *)
                (( kv_seen == 0 )) || { echo "spool-runner: ERROR: cannot mix key/value and positional lines in $file" >&2; return 1; }
                pos=$((pos + 1))
                case "$pos" in
                    1) REQ_NAME="$trimmed" ;;
                    2) REQ_SLUG="$trimmed" ;;
                    3) REQ_GROUPS="$trimmed" ;;
                    *) echo "spool-runner: ERROR: too many lines in request file $file" >&2; return 1 ;;
                esac
                ;;
        esac
    done < "$file"
    if [[ -z "$REQ_NAME" || -z "$REQ_SLUG" || -z "$REQ_GROUPS" ]]; then
        echo "spool-runner: ERROR: incomplete request file $file (need NAME, SLUG, GROUP_LIST)" >&2
        return 1
    fi
}

shopt -s nullglob
rc=0

for request in "$REQUEST_DIR"/*; do
    [[ -f "$request" ]] || continue
    base="$(basename "$request")"
    stamp="$(date +%Y%m%dT%H%M%S)"
    processing="$PROCESSING_DIR/${stamp}-${base}"
    mv "$request" "$processing" 2>/dev/null || continue

    echo "spool-runner: processing $base"
    if ! parse_request "$processing"; then
        mv "$processing" "$FAILED_DIR/${stamp}-${base}"
        rc=1
        continue
    fi

    output="$PROCESSING_DIR/${stamp}-${base}.log"
    if "$CREATE_PROJECT" --name "$REQ_NAME" --slug "$REQ_SLUG" --groups "$REQ_GROUPS" >"$output" 2>&1; then
        cat "$output"
        mv "$output" "$DONE_DIR/${stamp}-${base}.log"
        mv "$processing" "$DONE_DIR/${stamp}-${base}"
        echo "spool-runner: done $base"
    else
        status=$?
        cat "$output" >&2 || true
        mv "$output" "$FAILED_DIR/${stamp}-${base}.log" 2>/dev/null || true
        mv "$processing" "$FAILED_DIR/${stamp}-${base}"
        echo "spool-runner: FAILED $base (exit $status)" >&2
        rc=1
    fi
done

exit "$rc"

#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly encrypted, deduplicated off-host backup using restic.
#
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV).
#
# Design:
# * restic gives content-addressed chunk dedup, compression and client-side
#   encryption. The offsite target only ever holds ciphertext.
# * Use an append-only repository credential on the host: this box can add
#   snapshots but cannot delete or overwrite them, so a compromised production
#   host cannot destroy its own off-host history. Pruning runs separately from
#   a trusted workstation with full repository credentials.
# * The newest Postgres dump dir and Nextcloud snapshot dir are bind-mounted
#   at stable paths under OFFSITE_MOUNT_DIR in the unit's private mount
#   namespace. Stable paths let restic's parent snapshot skip unchanged files
#   by metadata instead of re-reading them nightly.
# * Stalwart's nightly tarball is gzip; it is streamed through zcat so restic
#   chunks the raw tar and deduplicates unchanged RocksDB tables.
# * Only data that cannot be rebuilt is sent. Deploy builds, container images,
#   package caches, model weights, monitoring TSDB, previews and logs are
#   deliberately excluded.
#
# Metrics: commons_backup_offsite_* in the node_exporter textfile collector.
set -uo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-offsite: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${OFFSITE_TARGET:=}"
: "${OFFSITE_PASSWORD_FILE:=/etc/commons/offsite-restic.pass}"
: "${OFFSITE_CACHE_DIR:=/var/cache/commons-restic}"
: "${OFFSITE_LIMIT_UPLOAD:=4000}"
: "${OFFSITE_RCLONE_PROGRAM:=}"
: "${OFFSITE_RCLONE_ARGS:=serve restic --stdio}"
: "${OFFSITE_MOUNT_DIR:=/run/commons-offsite}"
: "${COMMONS_HOST:=$(hostname -s 2>/dev/null || hostname)}"
: "${OFFSITE_HOST_TAG:=$COMMONS_HOST}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"
: "${OFFSITE_REQUIRE_POSTGRES:=1}"
: "${OFFSITE_REQUIRE_NEXTCLOUD:=1}"
: "${OFFSITE_REQUIRE_STALWART:=1}"

if [[ -z "$OFFSITE_TARGET" ]]; then
  echo "commons-backup-offsite: OFFSITE_TARGET is not configured" >&2
  exit 1
fi
if [[ ! -r "$OFFSITE_PASSWORD_FILE" ]]; then
  echo "commons-backup-offsite: cannot read OFFSITE_PASSWORD_FILE: $OFFSITE_PASSWORD_FILE" >&2
  exit 1
fi

export RESTIC_REPOSITORY="$OFFSITE_TARGET"
export RESTIC_PASSWORD_FILE="$OFFSITE_PASSWORD_FILE"
export RESTIC_CACHE_DIR="$OFFSITE_CACHE_DIR"

TEXTFILE="$TEXTFILE_DIR/commons_backup_offsite.prom"
MNT="$OFFSITE_MOUNT_DIR"

ERR_LOG=$(mktemp "${TMPDIR:-/tmp}/commons-offsite.XXXXXX") || {
  echo "commons-backup-offsite: cannot create temporary error log" >&2
  exit 1
}

R=(restic)
if [[ -n "$OFFSITE_RCLONE_PROGRAM" ]]; then
  R+=(-o "rclone.program=$OFFSITE_RCLONE_PROGRAM")
  if [[ -n "$OFFSITE_RCLONE_ARGS" ]]; then
    R+=(-o "rclone.args=$OFFSITE_RCLONE_ARGS")
  fi
fi
R+=(--limit-upload "$OFFSITE_LIMIT_UPLOAD" --host "$OFFSITE_HOST_TAG")

newest() {
  local dir=$1
  shift
  [[ -d "$dir" ]] || return 0
  find "$dir" -mindepth 1 -maxdepth 1 "$@" 2>/dev/null | sort | tail -n 1
}

mounted_postgres=0
mounted_nextcloud=0
cleanup() {
  local rc=$?
  set +e
  if [[ "$mounted_postgres" -eq 1 ]]; then
    umount "$MNT/postgres" 2>/dev/null || true
  fi
  if [[ "$mounted_nextcloud" -eq 1 ]]; then
    umount "$MNT/nextcloud" 2>/dev/null || true
  fi
  rm -f "$ERR_LOG"
  exit "$rc"
}
trap cleanup EXIT

start=$(date +%s)
failed=0
added=0

mkdir -p "$MNT/postgres" "$MNT/nextcloud" || {
  echo "commons-backup-offsite: cannot create mountpoints under $MNT" >&2
  exit 1
}

pg=$(newest "$BACKUP_ROOT/postgres" -type d -name '2*')
if [[ -n "$pg" ]]; then
  if mount --bind -o ro "$pg" "$MNT/postgres"; then
    mounted_postgres=1
    echo "postgres <- $pg"
  else
    echo "FAILED: bind mount postgres snapshot" >&2
    failed=$((failed + 1))
  fi
elif [[ "$OFFSITE_REQUIRE_POSTGRES" == 1 ]]; then
  echo "FAILED: no postgres dump directory under $BACKUP_ROOT/postgres" >&2
  failed=$((failed + 1))
else
  echo "skip (no postgres dump directory)"
fi

nc=$(newest "$BACKUP_ROOT/nextcloud-data" -type d -name '2*')
if [[ -n "$nc" ]]; then
  if mount --bind -o ro "$nc" "$MNT/nextcloud"; then
    mounted_nextcloud=1
    echo "nextcloud <- $nc"
  else
    echo "FAILED: bind mount nextcloud snapshot" >&2
    failed=$((failed + 1))
  fi
elif [[ "$OFFSITE_REQUIRE_NEXTCLOUD" == 1 ]]; then
  echo "FAILED: no nextcloud snapshot directory under $BACKUP_ROOT/nextcloud-data" >&2
  failed=$((failed + 1))
else
  echo "skip (no nextcloud snapshot directory)"
fi

paths=(
  "$BACKUP_ROOT/lldap" "$BACKUP_ROOT/nocodb" "$BACKUP_ROOT/moodle"
  /etc /root /usr/local/lib /usr/local/bin /var/lib/commons
  /var/lib/nextcloud/apps /var/lib/nocodb
  /var/lib/grafana/grafana.db
)
if [[ "$mounted_postgres" -eq 1 ]]; then
  paths=("$MNT/postgres" "${paths[@]}")
fi
if [[ "$mounted_nextcloud" -eq 1 ]]; then
  paths=("$MNT/nextcloud" "${paths[@]}")
fi
if [[ -n "${OFFSITE_EXTRA_PATHS:-}" ]]; then
  read -r -a extra_paths <<< "$OFFSITE_EXTRA_PATHS"
  paths+=("${extra_paths[@]}")
fi

existing=()
for p in "${paths[@]}"; do
  if [[ -e "$p" ]]; then
    existing+=("$p")
  else
    echo "skip (missing): $p"
  fi
done

excludes=(
  --exclude-caches
  --exclude '**/node_modules' --exclude '**/.cache' --exclude '**/.npm'
  --exclude "$MNT/nextcloud/data/appdata_*/preview"
  --exclude "$MNT/nextcloud/data/*/cache"
  --exclude "$MNT/nextcloud/data/*/uploads"
  --exclude "$MNT/nextcloud/data/updater-*"
  --exclude "$MNT/nextcloud/data/*.log"
  --exclude '/etc/pacman.d/gnupg'
  --exclude '*.pacnew' --exclude '*.pacsave'
)
if [[ -n "${OFFSITE_EXTRA_EXCLUDES:-}" ]]; then
  read -r -a extra_excludes <<< "$OFFSITE_EXTRA_EXCLUDES"
  for pat in "${extra_excludes[@]}"; do
    excludes+=(--exclude "$pat")
  done
fi

summary() {
  python3 -c 'import json,sys
d = 0
for line in sys.stdin:
    try:
        j = json.loads(line)
    except Exception:
        continue
    if j.get("message_type") == "summary":
        d += j.get("data_added_packed", j.get("data_added", 0))
print(d)'
}

if [[ ${#existing[@]} -gt 0 ]]; then
  out=$("${R[@]}" backup --json --tag nightly --tag files "${excludes[@]}" "${existing[@]}" 2>"$ERR_LOG")
  rc=$?
  # restic exits 3 when some files were unreadable but the snapshot was written.
  if [[ $rc -eq 0 || $rc -eq 3 ]]; then
    added=$((added + $(printf '%s\n' "$out" | summary)))
    if [[ $rc -eq 3 ]]; then
      echo "warning: some files unreadable" >&2
      tail -n 5 "$ERR_LOG" >&2
    fi
  else
    echo "FAILED: files snapshot (rc=$rc)" >&2
    tail -n 20 "$ERR_LOG" >&2
    failed=$((failed + 1))
  fi
else
  echo "FAILED: no paths to back up" >&2
  failed=$((failed + 1))
fi

st=$(newest "$BACKUP_ROOT/stalwart-mail" -type f -name 'stalwart-mail-*.tar.gz')
if [[ -n "$st" ]]; then
  out=$("${R[@]}" backup --json --tag nightly --tag stalwart \
    --stdin-filename stalwart-mail.tar --stdin-from-command -- zcat "$st" 2>"$ERR_LOG")
  rc=$?
  if [[ $rc -eq 0 || $rc -eq 3 ]]; then
    added=$((added + $(printf '%s\n' "$out" | summary)))
    if [[ $rc -eq 3 ]]; then
      echo "warning: some stalwart files unreadable" >&2
      tail -n 5 "$ERR_LOG" >&2
    fi
  else
    echo "FAILED: stalwart snapshot (rc=$rc)" >&2
    tail -n 20 "$ERR_LOG" >&2
    failed=$((failed + 1))
  fi
elif [[ "$OFFSITE_REQUIRE_STALWART" == 1 ]]; then
  echo "FAILED: no stalwart tarball under $BACKUP_ROOT/stalwart-mail" >&2
  failed=$((failed + 1))
else
  echo "skip (no stalwart tarball)"
fi

dur=$(( $(date +%s) - start ))
prev_ok=$(grep -h '^commons_backup_offsite_last_success_timestamp_seconds ' "$TEXTFILE" 2>/dev/null \
  | awk '{print $2}' | tail -n 1 || true)

if install -d -m 755 "$TEXTFILE_DIR" 2>/dev/null; then
  {
    echo "# HELP commons_backup_offsite_failures Failed snapshots in the last off-host run."
    echo "# TYPE commons_backup_offsite_failures gauge"
    echo "commons_backup_offsite_failures $failed"
    echo "# HELP commons_backup_offsite_added_bytes Bytes (compressed) uploaded by the last run."
    echo "# TYPE commons_backup_offsite_added_bytes gauge"
    echo "commons_backup_offsite_added_bytes $added"
    echo "# HELP commons_backup_offsite_duration_seconds Wall time of the last run."
    echo "# TYPE commons_backup_offsite_duration_seconds gauge"
    echo "commons_backup_offsite_duration_seconds $dur"
    echo "# HELP commons_backup_offsite_last_success_timestamp_seconds Last fully successful off-host run."
    echo "# TYPE commons_backup_offsite_last_success_timestamp_seconds gauge"
    if [[ $failed -eq 0 ]]; then
      echo "commons_backup_offsite_last_success_timestamp_seconds $(date +%s)"
    elif [[ -n "$prev_ok" ]]; then
      # Keep the previous success timestamp so staleness measures time since
      # the last GOOD run, not the last attempt.
      echo "commons_backup_offsite_last_success_timestamp_seconds $prev_ok"
    fi
  } > "$TEXTFILE.$$" && mv "$TEXTFILE.$$" "$TEXTFILE" && chmod 644 "$TEXTFILE"
else
  echo "warning: cannot create textfile directory $TEXTFILE_DIR" >&2
fi

echo "done: failed=$failed added=${added}B duration=${dur}s"
[[ $failed -eq 0 ]]

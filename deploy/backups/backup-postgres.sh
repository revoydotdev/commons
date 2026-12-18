#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nightly logical backup of every database on the local PostgreSQL cluster,
# plus cluster-global roles (`pg_dumpall --globals-only`).
#
# Reads /etc/commons/backup.env (override with COMMONS_BACKUP_ENV). Dumps are
# written in custom format, compressed, under:
#   ${BACKUP_ROOT}/postgres/<YYYYmmdd-HHMMSS>/
# Restore with pg_restore. Dumps contain password hashes, so directories are
# created 0700 and files 0600. Metrics are written to the node_exporter
# textfile collector as commons_backup_postgres_*.
set -uo pipefail
umask 077

ENV_FILE="${COMMONS_BACKUP_ENV:-/etc/commons/backup.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "commons-backup-postgres: cannot read $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${BACKUP_ROOT:=/var/backups/commons}"
: "${POSTGRES_OS_USER:=postgres}"
: "${POSTGRES_RETENTION_DAYS:=30}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"

STAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_ROOT/postgres/$STAMP"
TEXTFILE="$TEXTFILE_DIR/commons_backup_postgres.prom"

install -d -m 700 "$BACKUP_ROOT" "$DEST" || exit 1
chmod 700 "$BACKUP_ROOT" "$DEST" || exit 1

failed=0
ok=0
bytes=0

if ! runuser -u "$POSTGRES_OS_USER" -- pg_dumpall --globals-only > "$DEST/globals.sql.partial" \
   || [[ ! -s "$DEST/globals.sql.partial" ]]; then
  rm -f "$DEST/globals.sql.partial"
  echo "FAILED: globals" >&2
  failed=$((failed + 1))
else
  mv "$DEST/globals.sql.partial" "$DEST/globals.sql"
  chmod 600 "$DEST/globals.sql"
fi

if ! db_list=$(runuser -u "$POSTGRES_OS_USER" -- psql -AtX -c \
  "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY 1"); then
  db_list=""
fi

dbs=()
while IFS= read -r db; do
  [[ -n "$db" ]] && dbs+=("$db")
done <<< "$db_list"

if [[ ${#dbs[@]} -eq 0 ]]; then
  echo "FAILED: could not list databases" >&2
  failed=$((failed + 1))
fi

for db in "${dbs[@]}"; do
  out="$DEST/$db.dump"
  if runuser -u "$POSTGRES_OS_USER" -- pg_dump -Fc -Z 6 "$db" > "$out.partial" \
     && [[ -s "$out.partial" ]]; then
    mv "$out.partial" "$out"
    chmod 600 "$out"
    ok=$((ok + 1))
    echo "ok: $db ($(du -h "$out" | cut -f1))"
  else
    rm -f "$out.partial"
    echo "FAILED: $db" >&2
    failed=$((failed + 1))
  fi
done

# Optional application database running in its own compose-managed Postgres
# container. Enable by setting EXTRA_POSTGRES_COMPOSE_PROJECT in backup.env;
# the container is located by compose labels rather than by container name.
if [[ -n "${EXTRA_POSTGRES_COMPOSE_PROJECT:-}" ]]; then
  extra_service="${EXTRA_POSTGRES_COMPOSE_SERVICE:-db}"
  extra_name="${EXTRA_POSTGRES_DB_NAME:-extra}"
  cid=$(docker ps -q \
    --filter "label=com.docker.compose.project=${EXTRA_POSTGRES_COMPOSE_PROJECT}" \
    --filter "label=com.docker.compose.service=${extra_service}" 2>/dev/null | head -n 1)
  if [[ -n "$cid" ]]; then
    out="$DEST/${extra_name}.dump"
    if docker exec "$cid" sh -c 'pg_dump -U "$POSTGRES_USER" -Fc -Z 6 "${POSTGRES_DB:-$POSTGRES_USER}"' \
         > "$out.partial" && [[ -s "$out.partial" ]]; then
      mv "$out.partial" "$out"
      chmod 600 "$out"
      ok=$((ok + 1))
      echo "ok: ${extra_name} ($(du -h "$out" | cut -f1))"
    else
      rm -f "$out.partial"
      echo "FAILED: ${extra_name}" >&2
      failed=$((failed + 1))
    fi
  else
    echo "FAILED: compose database container not found (${EXTRA_POSTGRES_COMPOSE_PROJECT}/${extra_service})" >&2
    failed=$((failed + 1))
  fi
fi

bytes=$(du -sb "$DEST" | cut -f1)

# Retention by age; never removes the run that just finished.
find "$BACKUP_ROOT/postgres" -mindepth 1 -maxdepth 1 -type d -name '2*' \
  -mtime +"$POSTGRES_RETENTION_DAYS" ! -path "$DEST" -exec rm -rf -- {} +

prev_ok=$(grep -h '^commons_backup_postgres_last_success_timestamp_seconds ' "$TEXTFILE" 2>/dev/null \
  | awk '{print $2}' | tail -n 1 || true)

if install -d -m 755 "$TEXTFILE_DIR" 2>/dev/null; then
  {
    echo "# HELP commons_backup_postgres_databases_ok Databases dumped successfully in the last run."
    echo "# TYPE commons_backup_postgres_databases_ok gauge"
    echo "commons_backup_postgres_databases_ok $ok"
    echo "# HELP commons_backup_postgres_failures Dumps (including globals) that failed in the last run."
    echo "# TYPE commons_backup_postgres_failures gauge"
    echo "commons_backup_postgres_failures $failed"
    echo "# HELP commons_backup_postgres_bytes Size of the last run's dump directory."
    echo "# TYPE commons_backup_postgres_bytes gauge"
    echo "commons_backup_postgres_bytes $bytes"
    echo "# HELP commons_backup_postgres_last_success_timestamp_seconds Last fully successful dump run."
    echo "# TYPE commons_backup_postgres_last_success_timestamp_seconds gauge"
    if [[ $failed -eq 0 ]]; then
      echo "commons_backup_postgres_last_success_timestamp_seconds $(date +%s)"
    elif [[ -n "$prev_ok" ]]; then
      # Keep the previous success timestamp so staleness measures time since
      # the last GOOD run, not the last attempt.
      echo "commons_backup_postgres_last_success_timestamp_seconds $prev_ok"
    fi
  } > "$TEXTFILE.$$" && mv "$TEXTFILE.$$" "$TEXTFILE" && chmod 644 "$TEXTFILE"
else
  echo "warning: cannot create textfile directory $TEXTFILE_DIR" >&2
fi

echo "done: $ok ok, $failed failed, $bytes bytes -> $DEST"
[[ $failed -eq 0 ]]

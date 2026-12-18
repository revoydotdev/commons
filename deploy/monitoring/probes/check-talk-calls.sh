#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Talk active-calls probe (also drives the transcription warm-up path).
#
# Reads Nextcloud Talk call state from the database and exports the active
# call count. The file is world-readable so the caption/transcription router
# (a service with no database access) can observe whether a call is active.
#
# -1 means the probe query failed; missing data is never reported as zero.
#
# Run by commons-talk-calls.timer, scraped via node_exporter's textfile
# collector. Alerts live in deploy/monitoring/alerts.yml.
set -u

if [[ -r /etc/commons/commons.env ]]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/commons/commons.env
  set +a
fi

: "${ORG_DOMAIN:=example.org}"
: "${COMMONS_ROOT:=/opt/commons}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"
TEXTFILE_DIR="${TEXTFILE_DIR%/}"

OUT="$TEXTFILE_DIR/commons_talk_calls.prom"
NC_DB="${NEXTCLOUD_DB:-nextcloud}"
NC_DB_USER="${NEXTCLOUD_DB_USER:-nextcloud}"

count=-1
if n=$(cd /tmp && runuser -u "$NC_DB_USER" -- psql -d "$NC_DB" -XAtc \
    "SELECT count(*) FROM oc_talk_rooms WHERE active_since IS NOT NULL" 2>/dev/null) \
    && [[ "$n" =~ ^[0-9]+$ ]]; then
  count=$n
fi

tmp=$(mktemp "$TEXTFILE_DIR/.commons_talk_calls.XXXXXX")
{
  echo '# HELP commons_talk_active_calls Number of active Talk call participants (-1 = probe could not read the database)'
  echo '# TYPE commons_talk_active_calls gauge'
  echo "commons_talk_active_calls $count"
  echo '# HELP commons_talk_calls_probe_timestamp_seconds Unix time of the last Talk calls probe'
  echo '# TYPE commons_talk_calls_probe_timestamp_seconds gauge'
  echo "commons_talk_calls_probe_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"

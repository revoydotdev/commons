#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Failed-systemd-unit probe.
#
# WHY THIS EXISTS
#
# Prometheus can get this natively from node_exporter's systemd collector, but
# enabling that means editing node_exporter's ExecStart, and the textfile
# collector drop-in resets ExecStart. A separate textfile probe needs no edit
# to the exporter unit and matches the other Commons probes.
#
# A failure of systemctl itself must not read as "zero failed units", so the
# count stays -1 unless the command actually succeeded.
#
# Run by commons-failed-units.timer, scraped via node_exporter's textfile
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

OUT="$TEXTFILE_DIR/commons_failed_units.prom"

# `--legend=false` keeps the header/footer out; `--plain` avoids pager escapes.
count=-1
names=""
if units=$(systemctl list-units --state=failed --no-legend --plain --no-pager 2>/dev/null); then
  # Empty output legitimately means zero failed units.
  if [[ -z "${units//[[:space:]]/}" ]]; then
    count=0
  else
    count=$(printf '%s\n' "$units" | grep -c '\.' )
    names=$(printf '%s\n' "$units" | awk '{print $1}' | paste -sd, -)
  fi
fi

tmp=$(mktemp "$TEXTFILE_DIR/.commons_failed_units.XXXXXX")
{
  echo '# HELP commons_systemd_failed_units Number of systemd units in the failed state (-1 = probe could not read systemd)'
  echo '# TYPE commons_systemd_failed_units gauge'
  echo "commons_systemd_failed_units $count"
  echo '# HELP commons_failed_units_check_timestamp_seconds Unix time of the last failed-unit check'
  echo '# TYPE commons_failed_units_check_timestamp_seconds gauge'
  echo "commons_failed_units_check_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"

# Names go to the journal, not into a metric label: unit names are unbounded
# and would be a cardinality hazard on a gauge. The alert tells you to look.
[[ -n "$names" ]] && echo "FAILED UNITS: $names" >&2
exit 0

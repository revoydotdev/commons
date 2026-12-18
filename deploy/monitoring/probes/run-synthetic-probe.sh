#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Atomic wrapper for the authenticated synthetic probe.
#
# The companion script (scripts/syntheticProbe.mjs under COMMONS_ROOT) prints
# Prometheus exposition to stdout. Publish the sample whether or not the probe
# passed, then re-raise its exit code. A failed probe must still replace the
# previous sample so commons_synthetic_probe_success can reach 0. The previous
# form chained the move behind `&&`, so a failing probe never replaced the file.
# `[ -s ]` still guards a crash that leaves an empty file, retaining the last
# sample instead of dropping the series.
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

OUT="$TEXTFILE_DIR/commons_synthetic.prom"
TMP="$TEXTFILE_DIR/.commons_synthetic.prom.$$"

cd "$COMMONS_ROOT" || exit 1
if /usr/bin/node scripts/syntheticProbe.mjs > "$TMP"; then
  rc=0
else
  rc=$?
fi

if [[ -s "$TMP" ]]; then
  mv -f "$TMP" "$OUT"
else
  rm -f "$TMP"
fi
exit "$rc"

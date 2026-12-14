#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Plinth contributors
#
# Atomic wrapper for the authenticated synthetic probe.
#
# The companion script (scripts/syntheticProbe.mjs under PLINTH_ROOT) prints
# Prometheus exposition to stdout. Publish the sample whether or not the probe
# passed, then re-raise its exit code. A failed probe must still replace the
# previous sample so plinth_synthetic_probe_success can reach 0. The previous
# form chained the move behind `&&`, so a failing probe never replaced the file.
# `[ -s ]` still guards a crash that leaves an empty file, retaining the last
# sample instead of dropping the series.
set -u

if [[ -r /etc/plinth/plinth.env ]]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/plinth/plinth.env
  set +a
fi

: "${ORG_DOMAIN:=example.org}"
: "${PLINTH_ROOT:=/opt/plinth}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"
TEXTFILE_DIR="${TEXTFILE_DIR%/}"

OUT="$TEXTFILE_DIR/plinth_synthetic.prom"
TMP="$TEXTFILE_DIR/.plinth_synthetic.prom.$$"

cd "$PLINTH_ROOT" || exit 1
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

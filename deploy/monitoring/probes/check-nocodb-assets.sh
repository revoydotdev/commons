#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Plinth contributors
#
# Two-stage NocoDB dashboard asset probe.
#
# WHY THIS EXISTS
#
# A dashboard can stay up while its JavaScript and CSS assets stop serving,
# leaving user-visible breakage that no healthy endpoint check sees. This
# probe checks both the dashboard HTML and the assets it references.
#
# Run by plinth-nocodb-asset-check.timer, scraped via node_exporter's textfile
# collector. Alerts live in deploy/monitoring/alerts.yml.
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

OUT="$TEXTFILE_DIR/plinth_nocodb_assets.prom"
BASE="${PLINTH_BASE_URL:-https://${ORG_DOMAIN}}"
BASE="${BASE%/}"
COOKIE="${PLINTH_NOCODB_ASSET_COOKIE:-}"

ok=0
asset=""
curl_args=(-fsS -m 15)
if [[ -n "$COOKIE" ]]; then
  curl_args+=(-H "Cookie: $COOKIE")
fi
html=$(curl "${curl_args[@]}" "$BASE/nocodb/dashboard/" 2>/dev/null) || html=""

if [[ -n "$html" ]]; then
  # First stylesheet the dashboard will actually request.
  asset=$(grep -o 'href="/nocodb/dashboard/_nuxt/[^"]*\.css"' <<<"$html" | head -1 | cut -d'"' -f2)
  if [[ -n "$asset" ]] && curl -fsS -o /dev/null -m 15 "$BASE$asset" 2>/dev/null; then
    ok=1
  fi
fi

tmp=$(mktemp "$TEXTFILE_DIR/.plinth_nocodb_assets.XXXXXX")
{
  echo '# HELP plinth_nocodb_dashboard_asset_ok 1 if the NocoDB dashboard HTML references a fetchable _nuxt asset, else 0'
  echo '# TYPE plinth_nocodb_dashboard_asset_ok gauge'
  echo "plinth_nocodb_dashboard_asset_ok $ok"
  echo '# HELP plinth_nocodb_dashboard_asset_check_timestamp_seconds Unix time of the last asset check run'
  echo '# TYPE plinth_nocodb_dashboard_asset_check_timestamp_seconds gauge'
  echo "plinth_nocodb_dashboard_asset_check_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"

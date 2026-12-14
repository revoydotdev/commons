#!/usr/bin/env bash
# Apply placeholder branding to Nextcloud through occ.
#
# No organization logos or brand assets are bundled here. Pass placeholder or
# deployment-owned files via LOGO_FILE / BACKGROUND_FILE / FAVICON_FILE, and
# override the placeholder colors and name with deployment values.
#
# Template variables: ORG_DOMAIN, ORG_NAME.
# Example:
#   PRIMARY_COLOR="#4f46e5" BACKGROUND_COLOR="#ffffff" \
#   LOGO_FILE=/path/to/logo.svg ./apply-theming.sh

set -euo pipefail

ORG_DOMAIN="${ORG_DOMAIN:-example.org}"
ORG_NAME="${ORG_NAME:-Example Org}"
NEXTCLOUD_URL="${NEXTCLOUD_URL:-https://${ORG_DOMAIN}/cloud}"
NEXTCLOUD_OS_USER="${NEXTCLOUD_OS_USER:-nextcloud}"
OCC_BIN="${OCC_BIN:-/usr/bin/php}"
OCC_PATH="${OCC_PATH:-/var/www/nextcloud/occ}"

# Placeholder palette: override with real brand tokens at deployment time.
PRIMARY_COLOR="${PRIMARY_COLOR:-#4f46e5}"
BACKGROUND_COLOR="${BACKGROUND_COLOR:-#ffffff}"
THEME_NAME="${THEME_NAME:-${ORG_NAME}}"
SLOGAN="${SLOGAN:-${ORG_NAME} Cloud}"
LOGO_FILE="${LOGO_FILE:-}"
BACKGROUND_FILE="${BACKGROUND_FILE:-}"
FAVICON_FILE="${FAVICON_FILE:-}"

log() { echo "apply-theming: $*"; }

occ() {
  if [ "$(id -u)" -eq 0 ]; then
    sudo -u "${NEXTCLOUD_OS_USER}" "${OCC_BIN}" "${OCC_PATH}" "$@"
  else
    "${OCC_BIN}" "${OCC_PATH}" "$@"
  fi
}

if [ ! -f "${OCC_PATH}" ]; then
  log "FATAL: occ not found at ${OCC_PATH}" >&2
  exit 1
fi

log "applying name, slogan, url and placeholder palette to ${NEXTCLOUD_URL}"
occ theming:config name "${THEME_NAME}"
occ theming:config slogan "${SLOGAN}"
occ theming:config url "https://${ORG_DOMAIN}"
occ theming:config primary_color "${PRIMARY_COLOR}"
occ theming:config background_color "${BACKGROUND_COLOR}"

if [ -n "${LOGO_FILE}" ]; then
  [ -f "${LOGO_FILE}" ] || { log "FATAL: LOGO_FILE not found: ${LOGO_FILE}" >&2; exit 1; }
  occ theming:config logo "${LOGO_FILE}"
fi

if [ -f "${BACKGROUND_FILE}" ]; then
  occ theming:config background "${BACKGROUND_FILE}"
fi

if [ -f "${FAVICON_FILE}" ]; then
  occ theming:config favicon "${FAVICON_FILE}"
fi

# Theming is cached client-side; reload FPM so new requests pick up changes.
if command -v systemctl >/dev/null 2>&1; then
  systemctl reload php-fpm-legacy 2>/dev/null || true
fi

log "done (name=${THEME_NAME}, primary=${PRIMARY_COLOR}, background=${BACKGROUND_COLOR})"

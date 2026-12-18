#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Writes .env with a generated database password. Usage:
#   COMMONS_LEARN_URL=https://example.org/learn ./scripts/setup-env.sh
# Other COMMONS_LEARN_* / COMMONS_LDAP_* values already in the environment are copied in;
# see .env.example for the full list. Refuses to overwrite an existing .env.
set -eu
cd "$(dirname "$0")/.."

[ -e .env ] && { echo ".env already exists; leaving it untouched" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 1; }
: "${COMMONS_LEARN_URL:?set COMMONS_LEARN_URL to the public URL, e.g. https://example.org/learn}"

umask 077
{
  printf 'COMMONS_LEARN_URL=%s\n' "$COMMONS_LEARN_URL"
  printf 'COMMONS_LEARN_PORT=%s\n' "${COMMONS_LEARN_PORT:-8094}"
  printf 'COMMONS_LEARN_DB_HOST=db\nCOMMONS_LEARN_DB_NAME=moodle\nCOMMONS_LEARN_DB_USER=moodle\n'
  printf 'COMMONS_LEARN_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  for k in COMMONS_LEARN_SITE_NAME COMMONS_LEARN_SITE_SHORTNAME COMMONS_LEARN_ADMIN_USER COMMONS_LEARN_ADMIN_EMAIL \
           COMMONS_LEARN_BRAND_COLOUR COMMONS_LEARN_WELCOME_TITLE COMMONS_LEARN_WELCOME_SUBTITLE COMMONS_LEARN_WELCOME_BODY \
           COMMONS_LEARN_PUBLIC_PREVIEW COMMONS_LDAP_URL COMMONS_LDAP_BASE_DN COMMONS_LDAP_BIND_DN COMMONS_LDAP_BIND_PASSWORD \
           COMMONS_LDAP_USER_ATTRIBUTE COMMONS_LDAP_START_TLS COMMONS_LDAP_USER_FILTER COMMONS_PASSWORD_CHANGE_URL \
           COMMONS_LEARN_SMTP_HOSTS COMMONS_LEARN_SMTP_USER COMMONS_LEARN_SMTP_PASSWORD COMMONS_LEARN_NOREPLY_ADDRESS; do
    eval "v=\${$k-}"
    [ -n "$v" ] && printf '%s=%s\n' "$k" "$v"
  done
} > .env
echo "Created .env (mode 0600) with a random database password. Keep it out of version control."

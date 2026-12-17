#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Plinth contributors
#
# Writes .env with a generated database password. Usage:
#   PLINTH_LEARN_URL=https://example.org/learn ./scripts/setup-env.sh
# Other PLINTH_LEARN_* / PLINTH_LDAP_* values already in the environment are copied in;
# see .env.example for the full list. Refuses to overwrite an existing .env.
set -eu
cd "$(dirname "$0")/.."

[ -e .env ] && { echo ".env already exists; leaving it untouched" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 1; }
: "${PLINTH_LEARN_URL:?set PLINTH_LEARN_URL to the public URL, e.g. https://example.org/learn}"

umask 077
{
  printf 'PLINTH_LEARN_URL=%s\n' "$PLINTH_LEARN_URL"
  printf 'PLINTH_LEARN_PORT=%s\n' "${PLINTH_LEARN_PORT:-8094}"
  printf 'PLINTH_LEARN_DB_HOST=db\nPLINTH_LEARN_DB_NAME=moodle\nPLINTH_LEARN_DB_USER=moodle\n'
  printf 'PLINTH_LEARN_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  for k in PLINTH_LEARN_SITE_NAME PLINTH_LEARN_SITE_SHORTNAME PLINTH_LEARN_ADMIN_USER PLINTH_LEARN_ADMIN_EMAIL \
           PLINTH_LEARN_BRAND_COLOUR PLINTH_LEARN_WELCOME_TITLE PLINTH_LEARN_WELCOME_SUBTITLE PLINTH_LEARN_WELCOME_BODY \
           PLINTH_LEARN_PUBLIC_PREVIEW PLINTH_LDAP_URL PLINTH_LDAP_BASE_DN PLINTH_LDAP_BIND_DN PLINTH_LDAP_BIND_PASSWORD \
           PLINTH_LDAP_USER_ATTRIBUTE PLINTH_LDAP_START_TLS PLINTH_LDAP_USER_FILTER PLINTH_PASSWORD_CHANGE_URL \
           PLINTH_LEARN_SMTP_HOSTS PLINTH_LEARN_SMTP_USER PLINTH_LEARN_SMTP_PASSWORD PLINTH_LEARN_NOREPLY_ADDRESS; do
    eval "v=\${$k-}"
    [ -n "$v" ] && printf '%s=%s\n' "$k" "$v"
  done
} > .env
echo "Created .env (mode 0600) with a random database password. Keep it out of version control."

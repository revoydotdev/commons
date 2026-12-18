#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Idempotent. First run installs the Moodle database; every run applies plugin upgrades and
# re-applies Commons's configuration (cli/configure.php: theme, LDAP auth, outbound-call
# hardening, web service). The admin password and web-service token are written to 0600
# files next to .env and are never printed.
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env; run ./scripts/setup-env.sh first" >&2; exit 1; }
set -a; . ./.env; set +a
umask 077

dbq() { docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$1"' sh "$1"; }
installed=$(dbq "SELECT to_regclass('public.mdl_config') IS NOT NULL" | tr -d '[:space:]')

if [ "$installed" = t ]; then
    echo "Moodle database already installed; applying pending plugin installs/upgrades."
    docker compose exec -T -u www-data web php admin/cli/upgrade.php --non-interactive
else
    if [ ! -f .admin-password ]; then
        printf 'Aa!%s\n' "$(openssl rand -hex 24)" > .admin-password
    fi
    # The password goes through stdin so it stays out of process listings and shell history.
    docker compose exec -T -u www-data web sh -c \
      'IFS= read -r adminpass; exec php admin/cli/install_database.php --agree-license --lang=en --adminuser="$COMMONS_LEARN_ADMIN_USER" --adminpass="$adminpass" --adminemail="$COMMONS_LEARN_ADMIN_EMAIL" --fullname="$COMMONS_LEARN_SITE_NAME" --shortname="$COMMONS_LEARN_SITE_SHORTNAME"' \
      < .admin-password
    echo "Moodle installed; the administrator password is in .admin-password."
fi

docker compose exec -T -u www-data web php /var/www/html/commons-cli/configure.php
docker compose exec -T -u www-data web php /var/www/html/commons-cli/configure.php --token-only > .ws-token.new
mv .ws-token.new .ws-token
echo "Web-service token for the learning-moodle plugin written to .ws-token (mode 0600)."

#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Loads the synthetic demo course. Optional; delete the "Demo courses" category afterwards.
set -eu
cd "$(dirname "$0")/.."
exec docker compose exec -T -u www-data web php /var/www/html/commons-seed/seed.php

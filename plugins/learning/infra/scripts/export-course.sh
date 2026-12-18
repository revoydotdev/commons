#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Exports one course as a Moodle backup (.mbz), the format any Moodle can restore.
#   ./scripts/export-course.sh <course-id> [destination-dir]
# Prints "<filename>\t<path>" on success. Moodle has no web-service call for this, so the
# learning-moodle plugin's runExport hook should run this script and parse that line.
set -eu
cd "$(dirname "$0")/.."
id=${1:?course id required}
case "$id" in ''|*[!0-9]*) echo "course id must be a number" >&2; exit 2;; esac
dest=${2:-./exports}
mkdir -p "$dest"
tmp="/var/www/moodledata/temp/export-$id"
docker compose exec -T -u www-data web sh -c "mkdir -p '$tmp' && php admin/cli/backup.php --courseid=$id --destination='$tmp' >/dev/null"
file=$(docker compose exec -T -u www-data web sh -c "ls -1t '$tmp'/*.mbz | head -n 1" | tr -d '\r')
name=$(basename "$file")
docker compose exec -T -u www-data web cat "$file" > "$dest/$name"
docker compose exec -T -u www-data web rm -rf "$tmp"
printf '%s\t%s\n' "$name" "$dest/$name"

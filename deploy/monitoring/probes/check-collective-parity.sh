#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Groupfolder / Collective group-parity probe.
#
# Nextcloud groupfolders grant access to groups, and the matching Collective
# circle should contain the same groups. When the two drift apart, members
# lose access to files they are supposed to see. This probe counts groups
# attached to a groupfolder but absent from its collective circle.
#
# -1 means the probe query failed; missing data is never reported as zero.
#
# Run by commons-collective-parity.timer, scraped via node_exporter's textfile
# collector. Alerts live in deploy/monitoring/alerts.yml; see docs/RUNBOOKS.md.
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

OUT="$TEXTFILE_DIR/commons_collective_parity.prom"
NC_DB="${NEXTCLOUD_DB:-nextcloud}"
NC_DB_USER="${NEXTCLOUD_DB_USER:-postgres}"

psql_nc() { runuser -u "$NC_DB_USER" -- psql -d "$NC_DB" -At -F'|' -c "$1"; }

folders=$(psql_nc "SELECT f.mount_point, string_agg(g.group_id, ',') FROM oc_group_folders f JOIN oc_group_folders_groups g ON g.folder_id = f.folder_id GROUP BY f.folder_id, f.mount_point;") || folders=""
circles=$(psql_nc "SELECT c.display_name, COALESCE(string_agg(m.user_id, ',') FILTER (WHERE m.user_type IN (2,16)), '') FROM oc_collectives col JOIN oc_circles_circle c ON c.unique_id = col.circle_unique_id LEFT JOIN oc_circles_member m ON m.circle_id = c.unique_id WHERE col.trash_timestamp IS NULL GROUP BY col.id, c.display_name;") || circles=""

missing=-1
if [[ -n "$folders" && -n "$circles" ]]; then
  missing=$(FOLDERS="$folders" CIRCLES="$circles" python3 - <<'EOF'
import os, sys

# Collectives with no matching groupfolder (test artifacts, legacy dupes).
SKIP = {"Example Project", "Smoke Test", "Archive", "Newsletter-Digest"}
# collective display_name -> folder mount_point where the names differ
OVERRIDES = {"Admin (2)": "Admin"}

# Service-account groups (svc-*) are granted folder access only, never collective membership.
SERVICE_GROUP_PREFIX = "svc-"

folder_groups = {}
for line in os.environ["FOLDERS"].splitlines():
    mount, _, groups = line.partition("|")
    folder_groups[mount] = set(g for g in groups.split(",") if g and not g.startswith(SERVICE_GROUP_PREFIX))

missing = 0
for line in os.environ["CIRCLES"].splitlines():
    name, _, groups = line.partition("|")
    if name in SKIP:
        continue
    mount = OVERRIDES.get(name, name)
    if mount not in folder_groups:
        continue  # collective without a folder is not this failure class
    circle_groups = set(g for g in groups.split(",") if g)
    for g in sorted(folder_groups[mount] - circle_groups):
        print(f"PARITY GAP: collective '{name}' missing group {g} (present on groupfolder)", file=sys.stderr)
        missing += 1
print(missing)
EOF
  )
fi

tmp=$(mktemp "$TEXTFILE_DIR/.commons_collective_parity.XXXXXX")
{
  echo '# HELP commons_collective_group_parity_missing Groups attached to a groupfolder but absent from its collective circle (-1 = probe query failed)'
  echo '# TYPE commons_collective_group_parity_missing gauge'
  echo "commons_collective_group_parity_missing $missing"
  echo '# HELP commons_collective_parity_check_timestamp_seconds Unix time of the last parity check run'
  echo '# TYPE commons_collective_parity_check_timestamp_seconds gauge'
  echo "commons_collective_parity_check_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"

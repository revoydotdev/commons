#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Nextcloud release-visibility probe.
#
# WHY THIS EXISTS
#
# Nextcloud is often pinned in /etc/pacman.conf (IgnorePkg = nextcloud) with
# both built-in update signals disabled. Nothing tells anyone a newer Nextcloud
# exists, so the pin can quietly age into a security gap. This probe makes the
# gap visible as a metric and an alert. It never upgrades anything and never
# refreshes the pacman sync DB (no `pacman -Sy`).
#
# HOW
#
# - installed version: `pacman -Q nextcloud` (local DB, no network)
# - pinned:            `pacman-conf IgnorePkg` lists nextcloud
# - available version: `checkupdates` (pacman-contrib). It syncs a private temp
#   DB and never touches /var/lib/pacman, so it is the designated safe check.
#   checkupdates may hide ignored packages. When it does, the probe reports
#   repo_version_known=0 instead of a false "up to date".
#
# Runs as user http (group http can write the textfile directory). checkupdates
# must not run as root.
#
# Run by commons-nextcloud-release.timer (daily). Alerts live in
# deploy/monitoring/alerts.yml.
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

OUT="$TEXTFILE_DIR/commons_nextcloud_release.prom"

ver_major() { printf '%s' "${1%%.*}"; }
# Strip pacman's -pkgrel suffix: 34.0.4-1 -> 34.0.4
ver_upstream() { printf '%s' "${1%-*}"; }

probe_ok=1
installed_pkg=$(pacman -Q nextcloud 2>/dev/null | awk '{print $2}') || installed_pkg=""
if [[ -z "$installed_pkg" ]]; then
  probe_ok=0
fi
installed=$(ver_upstream "$installed_pkg")

pinned=0
if pacman-conf IgnorePkg 2>/dev/null | grep -qx 'nextcloud'; then
  pinned=1
fi

# checkupdates: exit 0 = updates listed, 2 = none, 1 = error.
repo_known=0
repo=""
cu_out=$(checkupdates 2>/dev/null); cu_rc=$?
if [[ $cu_rc -eq 1 ]]; then
  probe_ok=0
elif [[ $cu_rc -eq 0 || $cu_rc -eq 2 ]]; then
  line=$(printf '%s\n' "$cu_out" | awk '$1=="nextcloud"{print $4}')
  if [[ -n "$line" ]]; then
    repo=$(ver_upstream "$line"); repo_known=1
  elif [[ $pinned -eq 0 ]]; then
    # Not ignored and not listed: the repo is at the installed version.
    repo=$installed; repo_known=1
  fi
  # pinned and not listed: unknown (see caveat above). Leave repo_known=0.
fi

update_available=0; major_behind=0
if [[ $repo_known -eq 1 && -n "$installed" && -n "$repo" ]]; then
  # Newer when the repo version sorts last and differs from the installed one.
  if [[ "$repo" != "$installed" && "$(printf '%s\n%s\n' "$installed" "$repo" | sort -V | tail -n1)" == "$repo" ]]; then
    update_available=1
    (( $(ver_major "$repo") > $(ver_major "$installed") )) && major_behind=1
  fi
fi
installed_major=$(ver_major "$installed"); installed_major=${installed_major:-0}
repo_major=0
[[ $repo_known -eq 1 ]] && repo_major=$(ver_major "$repo")

tmp=$(mktemp "$TEXTFILE_DIR/.commons_nextcloud_release.XXXXXX")
{
  echo '# HELP commons_nextcloud_release_probe_ok 1 when the Nextcloud release probe could read pacman and checkupdates'
  echo '# TYPE commons_nextcloud_release_probe_ok gauge'
  echo "commons_nextcloud_release_probe_ok $probe_ok"
  echo '# HELP commons_nextcloud_pinned 1 when pacman IgnorePkg holds nextcloud back'
  echo '# TYPE commons_nextcloud_pinned gauge'
  echo "commons_nextcloud_pinned $pinned"
  echo '# HELP commons_nextcloud_installed_major Installed Nextcloud major version'
  echo '# TYPE commons_nextcloud_installed_major gauge'
  echo "commons_nextcloud_installed_major $installed_major"
  echo '# HELP commons_nextcloud_repo_version_known 1 when the available repo version could be determined'
  echo '# TYPE commons_nextcloud_repo_version_known gauge'
  echo "commons_nextcloud_repo_version_known $repo_known"
  echo '# HELP commons_nextcloud_repo_major Major version available in the repo (0 = unknown)'
  echo '# TYPE commons_nextcloud_repo_major gauge'
  echo "commons_nextcloud_repo_major $repo_major"
  echo '# HELP commons_nextcloud_update_available 1 when a newer Nextcloud is available than the installed one'
  echo '# TYPE commons_nextcloud_update_available gauge'
  echo "commons_nextcloud_update_available $update_available"
  echo '# HELP commons_nextcloud_major_update_available 1 when the available Nextcloud is a newer major'
  echo '# TYPE commons_nextcloud_major_update_available gauge'
  echo "commons_nextcloud_major_update_available $major_behind"
  echo '# HELP commons_nextcloud_release_check_timestamp_seconds Unix time of the last Nextcloud release check'
  echo '# TYPE commons_nextcloud_release_check_timestamp_seconds gauge'
  echo "commons_nextcloud_release_check_timestamp_seconds $(date +%s)"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"

# Versions go to the journal, not labels: the alert text points the operator here.
echo "nextcloud installed=${installed_pkg:-unknown} repo=${repo:-unknown} pinned=$pinned" >&2
exit 0

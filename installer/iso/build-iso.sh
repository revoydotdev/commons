#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Build the Commons installer ISO. Needs root and the `archiso` package.
# Not run in CI. Output: installer/iso/out/commons-installer-*.iso
#
# Usage: sudo installer/iso/build-iso.sh [--work DIR] [--out DIR]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="$HERE/work"
OUT="$HERE/out"

while [ $# -gt 0 ]; do
  case "$1" in
    --work) WORK="$2"; shift 2 ;;
    --out)  OUT="$2"; shift 2 ;;
    -h|--help) sed -n '2,8p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "build-iso.sh: must run as root (mkarchiso needs it). Re-run with sudo." >&2
  exit 1
fi
if ! command -v mkarchiso >/dev/null 2>&1; then
  echo "build-iso.sh: mkarchiso not found. Install the 'archiso' package first." >&2
  exit 1
fi
for f in installer/archinstall/commons_install.py installer/catalog.json installer/commons_setup; do
  if [ ! -e "$REPO/$f" ]; then
    echo "build-iso.sh: $f is missing from the repository; refusing to build an ISO without it." >&2
    exit 1
  fi
done

STAGE="$WORK/profile"
rm -rf "$STAGE"
mkdir -p "$STAGE" "$OUT"

# Copy the profile, then stage the Commons tree into it. The repository itself
# is never modified. The tree lands in /opt/commons-installer on the live
# system; commons-install copies it to /opt/commons on the installed one.
cp -a "$HERE/profiledef.sh" "$HERE/packages.x86_64" "$HERE/pacman.conf" \
      "$HERE/airootfs" "$HERE/efiboot" "$STAGE/"
DEST="$STAGE/airootfs/opt/commons-installer"
mkdir -p "$DEST"
tar -C "$REPO" \
    --exclude=.git --exclude=node_modules --exclude=__pycache__ \
    --exclude='installer/iso/work' --exclude='installer/iso/out' \
    -cf - . | tar -C "$DEST" -xf -

mkarchiso -v -w "$WORK/mkarchiso" -o "$OUT" "$STAGE"
echo "ISO written to $OUT"

#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Build the patched lemmy-ui image: upstream lemmy-ui at a pinned tag + ui/*.patch +
# forum-terms.py wording from forum-ui.json.
#
# We carry patches, not a fork. Each ui/*.patch is a diff against upstream, applied in
# name order, so a lemmy-ui upgrade is "bump LEMMY_UI_TAG, re-run, fix any hunk that
# no longer applies". Strings go through forum-terms.py (en.json keys), not into TSX.
# Upstream's own Dockerfile is used unchanged.
#
#   FORUM_UI_CONFIG=./forum-ui.json ./build.sh   -> builds commons-lemmy-ui:<tag>-pf1 locally
#   ./build.sh --check                           -> clone, apply patches, run forum-terms, no docker build
#   ./build.sh --install                         -> also streams the image to a host (see below)
#
# --install pipes `docker save` into $LEMMY_REMOTE_SHELL (for example "ssh admin@forum-host"),
# which must run `sudo docker load` for you. Deploying is a separate step (README.md):
# point docker-compose.yml's LEMMY_UI_IMAGE at the new tag and restart commons-lemmy.service.
#
# Build-time network pulls (declared in plugins/forum/plugin.mjs sovereignty): git clone of
# the lemmy-ui repo and its lemmy-translations submodule from GitHub, then the Dockerfile's
# base image and npm/pnpm registry fetches.

set -euo pipefail

LEMMY_UI_TAG="0.19.20"   # keep in step with theme/build.sh, test/docker-compose.yml and LEMMY_VERSION
IMAGE="commons-lemmy-ui:${LEMMY_UI_TAG}-pf1"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${FORUM_UI_CONFIG:-${HERE}/forum-ui.json}"

if [ ! -f "$CONFIG" ]; then
  echo "ERROR: $CONFIG not found. Copy forum-ui.example.json to forum-ui.json and edit it," >&2
  echo "       or point FORUM_UI_CONFIG at your own file (supportEmail is required)." >&2
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Submodules are required: lemmy-translations is a submodule and the Dockerfile COPYs it.
git clone -q --depth 1 --branch "$LEMMY_UI_TAG" --recurse-submodules --shallow-submodules \
  https://github.com/LemmyNet/lemmy-ui.git "$WORK/lemmy-ui"
for patch in "${HERE}"/*.patch; do
  git -C "$WORK/lemmy-ui" apply --check "$patch"
  git -C "$WORK/lemmy-ui" apply "$patch"
  echo "applied $(basename "$patch")"
done

python3 "${HERE}/forum-terms.py" "$WORK/lemmy-ui/lemmy-translations/translations/en.json" \
  --config "$CONFIG" --navbar "$WORK/lemmy-ui/src/shared/components/app/navbar.tsx"

if [ "${1:-}" = "--check" ]; then
  echo "check ok: patches apply to ${LEMMY_UI_TAG} and terms resolve (no image built)"
  exit 0
fi

docker build -t "$IMAGE" "$WORK/lemmy-ui"
echo "built $IMAGE"

if [ "${1:-}" = "--install" ]; then
  : "${LEMMY_REMOTE_SHELL:?set LEMMY_REMOTE_SHELL, e.g. 'ssh admin@forum-host'}"
  docker save "$IMAGE" | $LEMMY_REMOTE_SHELL "sudo docker load"
  echo "loaded $IMAGE on the remote host (not yet in use: see README.md)"
fi

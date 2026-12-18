#!/usr/bin/env bash
# Start the disposable local Lemmy test stack and seed it. Never touches production.
#
#   ./up.sh     build missing artifacts if needed, start, seed
#   ./down.sh   tear down and delete all volumes
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LEMMY_DIR="$(cd "${HERE}/.." && pwd)"   # plugins/forum
UI_IMAGE="${LEMMY_UI_IMAGE:-commons-lemmy-ui:0.19.20-pf1}"

# The theme is a build artifact (not committed). Build it if the mount source is missing.
if [ ! -f "${LEMMY_DIR}/theme/dist/commons.css" ]; then
  echo "theme/dist/commons.css missing, building theme"
  "${LEMMY_DIR}/theme/build.sh"
fi

# The patched lemmy-ui image is built locally, not pulled. Build it if absent.
if ! docker image inspect "${UI_IMAGE}" >/dev/null 2>&1; then
  echo "image ${UI_IMAGE} missing, building with ui/build.sh"
  FORUM_UI_CONFIG="${FORUM_UI_CONFIG:-${LEMMY_DIR}/ui/forum-ui.example.json}" "${LEMMY_DIR}/ui/build.sh"
fi

export LEMMY_UI_IMAGE="${UI_IMAGE}"
docker compose -f "${HERE}/docker-compose.yml" -p commons-lemmy-test up -d

"${HERE}/seed.sh"
echo "up: stack running at http://127.0.0.1:18536 (credentials in ${HERE}/.env.test)"

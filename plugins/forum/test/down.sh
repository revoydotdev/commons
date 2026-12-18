#!/usr/bin/env bash
# Tear down the disposable test stack and delete its volumes (postgres + pict-rs data).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
docker compose -f "${HERE}/docker-compose.yml" -p commons-lemmy-test down -v
rm -f "${HERE}/.env.test"
echo "down: stack removed"

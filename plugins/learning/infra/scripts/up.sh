#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env; run ./scripts/setup-env.sh first" >&2; exit 1; }
exec docker compose up --build -d "$@"

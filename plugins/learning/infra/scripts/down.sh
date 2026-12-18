#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
set -eu
cd "$(dirname "$0")/.."
# Deliberately preserves all named volumes. Removing data needs an explicit manual
# `docker compose down --volumes` after a verified backup.
exec docker compose down "$@"

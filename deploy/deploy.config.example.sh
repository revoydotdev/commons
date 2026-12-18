#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Deployment configuration for deploy.sh.
# Copy this file to deploy.config.sh (gitignored) and edit it for your host.
# deploy.sh looks for ./deploy.config.sh, then deploy/deploy.config.sh, or a
# file passed with --config.
#
# The deployment also expects untracked environment files that are not
# reconstructible from the repository:
#   - .env                         frontend build-time variables
#   - apps/api/.env.production     backend runtime secrets
# Neither file is committed. Create both before running a full deploy.

# --- Identity and target ------------------------------------------------------
# Public identifiers for this Commons installation. Never bake real domains or
# hostnames into scripts; set them here.
ORG_DOMAIN="example.org"
COMMONS_HOST="commons.${ORG_DOMAIN}"

# SSH target. DEPLOY_USER must be able to sudo on the host without a password.
DEPLOY_USER="deploy"
DEPLOY_HOST="203.0.113.10"

# Root of the deployment tree on the host. Releases live under
# ${REMOTE_BASE_DIR}/releases; the current/web and backend symlinks live beside
# them.
REMOTE_BASE_DIR="/opt/commons"
REMOTE_RELEASES_DIR="${REMOTE_BASE_DIR}/releases"
FRONTEND_LINK_NAME="current"
BACKEND_LINK_NAME="server"

# --- Local layout -------------------------------------------------------------
# Paths are relative to the repository root deploy.sh is run from.
LOCAL_REPO_ROOT="."
LOCAL_BUILD_DIR="apps/web/dist"
LOCAL_BACKEND_DIR="apps/api"
LOCAL_MIGRATIONS_DIR="${LOCAL_BACKEND_DIR}/migrations"
LOCAL_OWNERSHIP_SQL="${LOCAL_BACKEND_DIR}/scripts/sql/normalize-object-ownership.sql"
FRONTEND_ENV_FILE=".env"
BACKEND_ENV_FILE="${LOCAL_BACKEND_DIR}/.env.production"

# --- Build and install commands ----------------------------------------------
# Executed locally from LOCAL_REPO_ROOT and remotely inside the release's backend
# directory, respectively. Leave BUILD_BACKEND_CMD empty when the backend ships
# as plain source (the default for Commons's Node ESM runtime). Set
# REMOTE_INSTALL_CMD only when the backend has runtime dependencies to install
# after the source rsync.
BUILD_FRONTEND_CMD="npm --workspace @commons/web run build"
BUILD_BACKEND_CMD=""
REMOTE_INSTALL_CMD=""

# --- Runtime ownership and services ------------------------------------------
DB_NAME="commons"
DB_APP_ROLE="commons"
DB_MIGRATION_USER="postgres"

WEB_USER="www-data"
WEB_GROUP="www-data"
BACKEND_OWNER="root:${WEB_GROUP}"
BACKEND_WRITABLE_DIRS="logs uploads tmp"

APP_SERVICE="commons-api"
WORKER_SERVICE="commons-worker"
WEB_SERVICE="nginx"
WEB_CONFIG_TEST_CMD="sudo ${WEB_SERVICE} -t"
ENABLE_WORKER_SERVICE="true"

# Health checks. Override the URLs if the public endpoints differ from
# https://${COMMONS_HOST}.
HEALTH_BACKEND_URL="https://${COMMONS_HOST}/api/health"
HEALTH_FRONTEND_URL="https://${COMMONS_HOST}/"
HEALTH_RETRIES="12"
HEALTH_DELAY_SECONDS="5"

# --- Release gate -------------------------------------------------------------
# A full or --frontend-only deploy refuses to run unless the tree is clean,
# HEAD is on DEPLOY_BRANCH and pushed, and (when enabled) CI is green for that
# commit. Set DEPLOY_VERIFY_CI="true" to require GitHub check runs via the gh
# CLI. The override flags (--skip-ci-verification, --allow-unverified-release)
# are deliberately command-line only and cannot be enabled from this file.
DEPLOY_BRANCH="main"
DEPLOY_VERIFY_CI="false"
DEPLOY_CI_WAIT_SECONDS="900"
# Check-run names that must be present and green when DEPLOY_VERIFY_CI="true".
DEPLOY_REQUIRED_CHECKS=""

# --- Retention ----------------------------------------------------------------
# Keep the newest N releases; the live and rollback targets are always kept.
KEEP_RELEASES="10"

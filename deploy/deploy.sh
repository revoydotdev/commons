#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Versioned deployment for Commons.
#
# A deploy builds the frontend, syncs the frontend build and backend source into
# a new immutable release directory on the target host, runs database
# migrations, swaps the `current` and `server` symlinks, restarts services, and
# verifies health. Any failure after the symlink swap rolls both links back and
# restarts the previous backend so the running process matches the link.
#
# All site-specific values come from deploy.config.sh (see
# deploy.config.example.sh). Nothing about a particular organisation, host,
# domain, or deployment path is hardcoded here.
#
# Usage:
#   deploy/deploy.sh [--config FILE] [options]
#   deploy/deploy.sh --help

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

FRONTEND_ONLY=false
CONFIG_FILE="${COMMONS_DEPLOY_CONFIG:-}"
CLI_RELEASE_OVERRIDE=""
CLI_RELEASE_OVERRIDE_REASON=""

RELEASE_SHA="unknown"
RELEASE_DESCRIBE="unknown"
RELEASE_BRANCH="unknown"
RELEASE_DIRTY_PATHS=""
RELEASE_OPERATOR="unknown"
RELEASE_GATE_VERDICT="pending"
RELEASE_CHECKS_SUMMARY="not checked"

CURRENT_FRONTEND_TARGET=""
CURRENT_BACKEND_TARGET=""
FRONTEND_SYMLINK_SWAPPED=false
BACKEND_SYMLINK_SWAPPED=false
MIGRATIONS_APPLIED=false
SSH_AGENT_PID_SPAWNED=""

usage() {
    cat <<'EOF'
Usage: deploy/deploy.sh [options] [--config FILE]

Deploys Commons into a new versioned release directory on the configured host.

Options:
  -f, --frontend-only            Rebuild and ship only the frontend. Backend
                                 source, migrations, and services are untouched.
  -c, --config FILE              Use FILE instead of ./deploy.config.sh or
                                 deploy/deploy.config.sh.
  --skip-ci-verification REASON  Waive CI status checks (reason is recorded in
                                 the release manifest). Command-line only.
  --allow-unverified-release REASON
                                 Waive all git/CI gates for this release.
                                 Command-line only.
  -h, --help                     Show this help and exit.

Configuration variables are documented in deploy/deploy.config.example.sh.
EOF
}

die() {
    echo "ERROR: $*" >&2
    exit 1
}

while (( $# > 0 )); do
    case "$1" in
        -f|--frontend-only)
            FRONTEND_ONLY=true
            shift
            ;;
        --config|-c)
            [[ $# -ge 2 && -n "$2" ]] || { echo "ERROR: $1 requires a file path" >&2; usage; exit 1; }
            CONFIG_FILE="$2"
            shift 2
            ;;
        --config=*)
            CONFIG_FILE="${1#--config=}"
            [[ -n "$CONFIG_FILE" ]] || { echo "ERROR: --config requires a file path" >&2; exit 1; }
            shift
            ;;
        --skip-ci-verification|--allow-unverified-release)
            [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || {
                echo "ERROR: $1 requires a reason, e.g. $1 \"CI provider unavailable\"" >&2
                usage
                exit 1
            }
            [[ -z "$CLI_RELEASE_OVERRIDE" ]] || { echo "ERROR: only one release override may be given" >&2; exit 1; }
            CLI_RELEASE_OVERRIDE="${1#--}"
            CLI_RELEASE_OVERRIDE_REASON="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            echo "ERROR: Unknown option: $1" >&2
            usage
            exit 1
            ;;
        *)
            if [[ -n "$CONFIG_FILE" ]]; then
                echo "ERROR: Unexpected argument: $1" >&2
                usage
                exit 1
            fi
            CONFIG_FILE="$1"
            shift
            ;;
    esac
done

if [[ -z "$CONFIG_FILE" ]]; then
    if [[ -f "./deploy.config.sh" ]]; then
        CONFIG_FILE="./deploy.config.sh"
    elif [[ -f "$SCRIPT_DIR/deploy.config.sh" ]]; then
        CONFIG_FILE="$SCRIPT_DIR/deploy.config.sh"
    else
        echo "ERROR: Missing deploy.config.sh. Copy deploy/deploy.config.example.sh to deploy.config.sh and edit it, or pass --config FILE." >&2
        exit 1
    fi
fi

if [[ ! -f "$CONFIG_FILE" ]]; then
    echo "ERROR: Configuration file not found: $CONFIG_FILE" >&2
    exit 1
fi

# shellcheck source=/dev/null
source "$CONFIG_FILE"

# Command-line overrides are never configurable from the sourced file.
RELEASE_OVERRIDE="$CLI_RELEASE_OVERRIDE"
RELEASE_OVERRIDE_REASON="$CLI_RELEASE_OVERRIDE_REASON"

# --- Defaults (all overridable in deploy.config.sh) ---------------------------
LOCAL_REPO_ROOT="${LOCAL_REPO_ROOT:-.}"
LOCAL_BUILD_DIR="${LOCAL_BUILD_DIR:-apps/web/dist}"
LOCAL_BACKEND_DIR="${LOCAL_BACKEND_DIR:-apps/api}"
LOCAL_MIGRATIONS_DIR="${LOCAL_MIGRATIONS_DIR:-$LOCAL_BACKEND_DIR/migrations}"
LOCAL_OWNERSHIP_SQL="${LOCAL_OWNERSHIP_SQL:-$LOCAL_BACKEND_DIR/scripts/sql/normalize-object-ownership.sql}"
FRONTEND_ENV_FILE="${FRONTEND_ENV_FILE:-.env}"
BACKEND_ENV_FILE="${BACKEND_ENV_FILE:-$LOCAL_BACKEND_DIR/.env.production}"

BUILD_FRONTEND_CMD="${BUILD_FRONTEND_CMD:-npm --workspace @commons/web run build}"
BUILD_BACKEND_CMD="${BUILD_BACKEND_CMD:-}"
REMOTE_INSTALL_CMD="${REMOTE_INSTALL_CMD:-}"

REMOTE_BASE_DIR="${REMOTE_BASE_DIR:-/opt/commons}"
REMOTE_RELEASES_DIR="${REMOTE_RELEASES_DIR:-$REMOTE_BASE_DIR/releases}"
FRONTEND_LINK_NAME="${FRONTEND_LINK_NAME:-current}"
BACKEND_LINK_NAME="${BACKEND_LINK_NAME:-server}"

DB_NAME="${DB_NAME:-commons}"
DB_APP_ROLE="${DB_APP_ROLE:-commons}"
DB_MIGRATION_USER="${DB_MIGRATION_USER:-postgres}"

WEB_USER="${WEB_USER:-www-data}"
WEB_GROUP="${WEB_GROUP:-$WEB_USER}"
BACKEND_OWNER="${BACKEND_OWNER:-root:$WEB_GROUP}"
BACKEND_WRITABLE_DIRS="${BACKEND_WRITABLE_DIRS:-logs uploads tmp}"

APP_SERVICE="${APP_SERVICE:-commons-api}"
WORKER_SERVICE="${WORKER_SERVICE:-commons-worker}"
WEB_SERVICE="${WEB_SERVICE:-nginx}"
WEB_CONFIG_TEST_CMD="${WEB_CONFIG_TEST_CMD:-sudo $WEB_SERVICE -t}"
ENABLE_WORKER_SERVICE="${ENABLE_WORKER_SERVICE:-true}"

COMMONS_HOST="${COMMONS_HOST:-}"
HEALTH_BACKEND_URL="${HEALTH_BACKEND_URL:-}"
HEALTH_FRONTEND_URL="${HEALTH_FRONTEND_URL:-}"
HEALTH_RETRIES="${HEALTH_RETRIES:-12}"
HEALTH_DELAY_SECONDS="${HEALTH_DELAY_SECONDS:-5}"

DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
DEPLOY_VERIFY_CI="${DEPLOY_VERIFY_CI:-false}"
DEPLOY_CI_WAIT_SECONDS="${DEPLOY_CI_WAIT_SECONDS:-900}"
DEPLOY_REQUIRED_CHECKS="${DEPLOY_REQUIRED_CHECKS:-}"
KEEP_RELEASES="${KEEP_RELEASES:-10}"

for required in DEPLOY_USER DEPLOY_HOST REMOTE_BASE_DIR; do
    [[ -n "${!required:-}" ]] || die "Missing required config variable: $required (see deploy/deploy.config.example.sh)"
done

if [[ -z "$HEALTH_BACKEND_URL" || -z "$HEALTH_FRONTEND_URL" ]]; then
    [[ -n "$COMMONS_HOST" ]] || die "Set COMMONS_HOST or explicit HEALTH_BACKEND_URL/HEALTH_FRONTEND_URL in deploy.config.sh"
    HEALTH_BACKEND_URL="${HEALTH_BACKEND_URL:-https://${COMMONS_HOST}/api/health}"
    HEALTH_FRONTEND_URL="${HEALTH_FRONTEND_URL:-https://${COMMONS_HOST}/}"
fi

LOG_FILE="${DEPLOY_LOG_FILE:-./deployment_$(date +%Y%m%d_%H%M%S).log}"
BUILD_BASE_ID="$(date +%Y-%m-%d)-$(git -C "$LOCAL_REPO_ROOT" rev-parse --short=7 HEAD 2>/dev/null || echo nogit)"
BUILD_DIR_NAME=""

RELEASE_DIR=""
FRONTEND_TARGET_DIR=""
BACKEND_TARGET_DIR=""
REMOTE_FRONTEND_LINK="$REMOTE_BASE_DIR/$FRONTEND_LINK_NAME"
REMOTE_BACKEND_LINK="$REMOTE_BASE_DIR/$BACKEND_LINK_NAME"

log() {
    local msg="$1"
    echo "$(date '+%Y-%m-%d %H:%M:%S') - $msg" | tee -a "$LOG_FILE"
}

remote_exec() {
    local cmd="$1"
    # shellcheck disable=SC2029
    ssh -o ConnectTimeout=10 -o ServerAliveInterval=60 -o ServerAliveCountMax=10 \
        "${DEPLOY_USER}@${DEPLOY_HOST}" "$cmd" 2>&1 | tee -a "$LOG_FILE"
    return "${PIPESTATUS[0]}"
}

json_escape() {
    printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' '
}

get_next_build_suffix() {
    local base="$1"
    local existing
    existing=$(ssh -o ConnectTimeout=5 "${DEPLOY_USER}@${DEPLOY_HOST}" \
        "ls -1 '$REMOTE_RELEASES_DIR' 2>/dev/null | grep -E '^${base}(-[a-z]+)?$' || true")

    if [[ -z "$existing" ]]; then
        echo ""
        return
    fi

    if grep -qxF "$base" <<< "$existing" && [[ "$(wc -l <<< "$existing")" -eq 1 ]]; then
        echo "-b"
        return
    fi

    declare -a suffixes=()
    while IFS= read -r dir; do
        [[ -n "$dir" ]] || continue
        if [[ "$dir" == "$base" ]]; then
            suffixes+=("")
        else
            suffixes+=("${dir#"$base"-}")
        fi
    done <<< "$existing"

    IFS=$'\n' sorted=($(printf '%s\n' "${suffixes[@]}" | LC_ALL=C sort))
    unset IFS
    local last="${sorted[${#sorted[@]}-1]}"
    if [[ -z "$last" ]]; then
        echo "-b"
        return
    fi

    local next="" carry=1 i=$(( ${#last} - 1 ))
    while (( i >= 0 )) && (( carry == 1 )); do
        local char="${last:$i:1}" ord next_char
        ord=$(printf "%d" "'$char")
        (( ord++ ))
        if (( ord <= 122 )); then
            next_char=$(printf "\\$(printf '%03o' "$ord")")
            next="$next_char$next"
            carry=0
        else
            next="a$next"
            carry=1
        fi
        (( i-- ))
    done
    if (( carry == 1 )); then
        next="a$next"
    fi
    echo "-$next"
}

cleanup() {
    if [[ -n "${SSH_AGENT_PID_SPAWNED:-}" ]]; then
        kill "$SSH_AGENT_PID_SPAWNED" 2>/dev/null || true
    fi
}

on_signal() {
    local sig="$1"
    log "Received SIG$sig - stopping. Check $REMOTE_FRONTEND_LINK and $REMOTE_BACKEND_LINK on the host if the deploy had already started swapping symlinks."
    cleanup
    trap - EXIT
    [[ "$sig" == "INT" ]] && exit 130 || exit 143
}

check_ssh_connectivity() {
    local key_name="${SSH_KEY_NAME:-id_ed25519}"
    local key_path="$HOME/.ssh/$key_name"

    if ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes \
        "${DEPLOY_USER}@${DEPLOY_HOST}" true 2>/dev/null; then
        log "SSH agent already authenticates to ${DEPLOY_HOST}."
        return 0
    fi

    if [[ -z "${SSH_AUTH_SOCK:-}" ]]; then
        eval "$(ssh-agent -s)" >/dev/null
        SSH_AGENT_PID_SPAWNED="$SSH_AGENT_PID"
    fi
    if [[ -S "/run/user/$(id -u)/ssh-agent.socket" ]]; then
        export SSH_AUTH_SOCK="/run/user/$(id -u)/ssh-agent.socket"
    fi

    if ! ssh-add -L 2>/dev/null | grep -q "$key_name"; then
        [[ -f "$key_path" ]] || die "SSH key not found at $key_path and agent cannot authenticate to ${DEPLOY_HOST}"
        if command -v ksshaskpass >/dev/null 2>&1; then
            SSH_ASKPASS="$(command -v ksshaskpass)" SSH_ASKPASS_REQUIRE=prefer \
                ssh-add "$key_path" </dev/null 2>/dev/null || die "Failed to load $key_path; preload it with: ssh-add $key_path"
        else
            die "SSH key is not loaded; preload it with: ssh-add $key_path"
        fi
    fi

    ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes \
        "${DEPLOY_USER}@${DEPLOY_HOST}" "echo OK" >/dev/null 2>&1 \
        || die "SSH connection to ${DEPLOY_USER}@${DEPLOY_HOST} failed"
    log "SSH connectivity verified."
}

validate_local_environment() {
    [[ -f "$LOCAL_REPO_ROOT/package.json" ]] || die "Run from the repository root (package.json not found under $LOCAL_REPO_ROOT)"
    [[ -d "$LOCAL_REPO_ROOT/$LOCAL_BACKEND_DIR" ]] || die "Backend directory not found: $LOCAL_BACKEND_DIR"

    if [[ -f "$LOCAL_REPO_ROOT/$FRONTEND_ENV_FILE" ]]; then
        log "Frontend environment file present: $FRONTEND_ENV_FILE"
    elif [[ "${REQUIRE_FRONTEND_ENV:-false}" == true ]]; then
        die "Missing frontend environment file: $FRONTEND_ENV_FILE"
    else
        log "WARNING: Frontend environment file $FRONTEND_ENV_FILE not present; continuing without it."
    fi

    if [[ "$FRONTEND_ONLY" != true ]]; then
        [[ -f "$LOCAL_REPO_ROOT/$BACKEND_ENV_FILE" ]] \
            || die "Missing backend environment file: $BACKEND_ENV_FILE"
    else
        log "Frontend-only mode: skipping backend environment validation."
    fi
}

collect_release_provenance() {
    RELEASE_SHA="$(git -C "$LOCAL_REPO_ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
    RELEASE_DESCRIBE="$(git -C "$LOCAL_REPO_ROOT" describe --always --dirty 2>/dev/null || echo unknown)"
    RELEASE_BRANCH="$(git -C "$LOCAL_REPO_ROOT" symbolic-ref --short HEAD 2>/dev/null || echo DETACHED)"
    RELEASE_DIRTY_PATHS="$(git -C "$LOCAL_REPO_ROOT" status --porcelain --untracked-files=all 2>/dev/null || true)"
    RELEASE_OPERATOR="$(git -C "$LOCAL_REPO_ROOT" config user.email 2>/dev/null || echo unknown) via $(id -un)@$(hostname)"
}

gate_refuse() {
    local message="$1" waive_flag="$2"
    if [[ "$RELEASE_OVERRIDE" == "$waive_flag" || "$RELEASE_OVERRIDE" == "allow-unverified-release" ]]; then
        log "WARNING: GATE OVERRIDDEN (--${RELEASE_OVERRIDE}): $message"
        log "WARNING: Override reason: ${RELEASE_OVERRIDE_REASON:-not given}"
        RELEASE_GATE_VERDICT="overridden"
        RETURN_OVERRIDE=1
        return 0
    fi
    log "ERROR: Release gate refused: $message"
    log "       Override (command line only): --${waive_flag} \"reason\""
    exit 1
}

verify_release_provenance() {
    RELEASE_GATE_VERDICT="passed"
    local waive_all="allow-unverified-release" waive_ci="skip-ci-verification"

    if [[ "$RELEASE_SHA" == "unknown" ]]; then
        gate_refuse "not inside a git work tree - a release must come from a commit" "$waive_all"
        RELEASE_CHECKS_SUMMARY="no git work tree"
        return 0
    fi

    if [[ -n "$RELEASE_DIRTY_PATHS" ]]; then
        log "Uncommitted changes:"
        while IFS= read -r line; do
            [[ -n "$line" ]] && log "  $line"
        done <<< "$RELEASE_DIRTY_PATHS"
        gate_refuse "working tree is not clean - what ships would match no commit. Commit it, or deploy from a detached worktree." "$waive_all"
        RELEASE_CHECKS_SUMMARY="git gate overridden"
        return 0
    fi

    if ! git -C "$LOCAL_REPO_ROOT" fetch --quiet origin "$DEPLOY_BRANCH" 2>/dev/null; then
        gate_refuse "could not fetch origin/$DEPLOY_BRANCH - cannot confirm HEAD is pushed" "$waive_all"
        RELEASE_CHECKS_SUMMARY="git gate overridden"
        return 0
    fi

    if [[ "$RELEASE_BRANCH" == "DETACHED" ]]; then
        if git -C "$LOCAL_REPO_ROOT" merge-base --is-ancestor HEAD "origin/$DEPLOY_BRANCH" 2>/dev/null; then
            local behind_by
            behind_by=$(git -C "$LOCAL_REPO_ROOT" rev-list --count "HEAD..origin/$DEPLOY_BRANCH" 2>/dev/null || echo '?')
            log "Detached HEAD is on origin/$DEPLOY_BRANCH ($behind_by commit(s) behind its tip)."
        else
            gate_refuse "detached HEAD ${RELEASE_SHA:0:12} is not on origin/$DEPLOY_BRANCH - push and merge it first" "$waive_all"
            RELEASE_CHECKS_SUMMARY="git gate overridden"
            return 0
        fi
    else
        if [[ "$RELEASE_BRANCH" != "$DEPLOY_BRANCH" ]]; then
            gate_refuse "HEAD is on '$RELEASE_BRANCH', not '$DEPLOY_BRANCH' (DEPLOY_BRANCH in deploy.config.sh)" "$waive_all"
            RELEASE_CHECKS_SUMMARY="git gate overridden"
            return 0
        fi
        local counts behind ahead
        counts=$(git -C "$LOCAL_REPO_ROOT" rev-list --left-right --count "origin/$DEPLOY_BRANCH...HEAD" 2>/dev/null || echo "0 0")
        behind="${counts%%[[:space:]]*}"
        ahead="${counts##*[[:space:]]}"
        if (( ahead > 0 )); then
            gate_refuse "HEAD is $ahead commit(s) ahead of origin/$DEPLOY_BRANCH - push first; CI has never seen this code" "$waive_all"
            RELEASE_CHECKS_SUMMARY="git gate overridden"
            return 0
        fi
        if (( behind > 0 )); then
            gate_refuse "HEAD is $behind commit(s) behind origin/$DEPLOY_BRANCH - that would ship stale code. Pull first." "$waive_all"
            RELEASE_CHECKS_SUMMARY="git gate overridden"
            return 0
        fi
    fi

    if [[ "$RELEASE_OVERRIDE" == "$waive_ci" || "$RELEASE_OVERRIDE" == "$waive_all" ]]; then
        log "WARNING: GATE OVERRIDDEN (--${RELEASE_OVERRIDE}): CI verification skipped."
        log "WARNING: Override reason: ${RELEASE_OVERRIDE_REASON:-not given}"
        RELEASE_GATE_VERDICT="overridden"
        RELEASE_CHECKS_SUMMARY="CI verification skipped by override"
        return 0
    fi

    if [[ "$DEPLOY_VERIFY_CI" != true ]]; then
        RELEASE_CHECKS_SUMMARY="CI verification disabled in deploy.config.sh"
        return 0
    fi

    if ! command -v gh >/dev/null 2>&1; then
        gate_refuse "GitHub CLI (gh) is not installed, so CI status cannot be read" "$waive_ci"
        RELEASE_CHECKS_SUMMARY="CI unavailable"
        return 0
    fi
    if ! gh auth status >/dev/null 2>&1; then
        gate_refuse "gh is not authenticated. Run: gh auth login" "$waive_ci"
        RELEASE_CHECKS_SUMMARY="CI unavailable"
        return 0
    fi

    local repo_slug
    repo_slug=$(git -C "$LOCAL_REPO_ROOT" remote get-url origin 2>/dev/null | sed -E 's#^git@[^:]+:##; s#^https?://[^/]+/##; s#\.git$##')
    if [[ -z "$repo_slug" || "$repo_slug" != */* ]]; then
        gate_refuse "could not determine GitHub repository from origin remote" "$waive_ci"
        RELEASE_CHECKS_SUMMARY="CI unavailable"
        return 0
    fi

    local full_sha deadline now summary=""
    full_sha=$(git -C "$LOCAL_REPO_ROOT" rev-parse HEAD)
    deadline=$(( $(date +%s) + DEPLOY_CI_WAIT_SECONDS ))

    while true; do
        summary=$(gh api "repos/${repo_slug}/commits/${full_sha}/check-runs?per_page=100" \
            --jq '.check_runs[] | [.name, .status, (.conclusion // "")] | @tsv' 2>/dev/null || true)
        local pending=0 failed=0 required_missing=0
        local required check name status conclusion
        if [[ -n "$DEPLOY_REQUIRED_CHECKS" ]]; then
            IFS=',' read -r -a required <<< "$DEPLOY_REQUIRED_CHECKS"
            for check in "${required[@]}"; do
                check="$(printf '%s' "$check" | sed 's/^ *//; s/ *$//')"
                [[ -n "$check" ]] || continue
                local line
                line=$(grep -F "$check"$'\t' <<< "$summary" | head -n 1 || true)
                if [[ -z "$line" ]]; then
                    required_missing=$((required_missing + 1))
                    continue
                fi
                IFS=$'\t' read -r name status conclusion <<< "$line"
                if [[ "$status" != "completed" ]]; then
                    pending=$((pending + 1))
                elif [[ "$conclusion" != "success" && "$conclusion" != "neutral" && "$conclusion" != "skipped" ]]; then
                    failed=$((failed + 1))
                fi
            done
        else
            while IFS=$'\t' read -r name status conclusion; do
                [[ -n "$name" ]] || continue
                if [[ "$status" != "completed" ]]; then
                    pending=$((pending + 1))
                elif [[ "$conclusion" != "success" && "$conclusion" != "neutral" && "$conclusion" != "skipped" ]]; then
                    failed=$((failed + 1))
                fi
            done <<< "$summary"
        fi

        if (( failed > 0 )); then
            RELEASE_CHECKS_SUMMARY="CI checks failed for ${full_sha:0:12}"
            gate_refuse "CI is not green for ${full_sha:0:12}" "$waive_ci"
            return 0
        fi
        if (( required_missing > 0 )); then
            RELEASE_CHECKS_SUMMARY="CI checks never ran for ${full_sha:0:12}"
            gate_refuse "required CI checks never ran for ${full_sha:0:12}" "$waive_ci"
            return 0
        fi
        if (( pending == 0 )); then
            RELEASE_CHECKS_SUMMARY="required checks green for ${full_sha:0:12}"
            log "CI checks passed for ${full_sha:0:12}."
            return 0
        fi

        now=$(date +%s)
        if (( now >= deadline )); then
            RELEASE_CHECKS_SUMMARY="CI timed out for ${full_sha:0:12}"
            gate_refuse "CI checks were still running after ${DEPLOY_CI_WAIT_SECONDS}s for ${full_sha:0:12}" "$waive_ci"
            return 0
        fi
        log "Waiting for CI checks ($pending pending)..."
        sleep 15
    done
}

fetch_current_targets() {
    CURRENT_FRONTEND_TARGET=$(ssh "${DEPLOY_USER}@${DEPLOY_HOST}" \
        "readlink -f '$REMOTE_FRONTEND_LINK' 2>/dev/null || echo ''" || true)
    CURRENT_BACKEND_TARGET=$(ssh "${DEPLOY_USER}@${DEPLOY_HOST}" \
        "readlink -f '$REMOTE_BACKEND_LINK' 2>/dev/null || echo ''" || true)
    log "Current frontend target: ${CURRENT_FRONTEND_TARGET:-<none>}"
    log "Current backend target:  ${CURRENT_BACKEND_TARGET:-<none>}"
}

swap_remote_symlink() {
    local link="$1" target="$2"
    remote_exec "set -e; link='$link'; target='$target'; tmp=\"\${link}.next.\$\$\"; sudo ln -sfn \"\$target\" \"\$tmp\"; sudo mv -Tf \"\$tmp\" \"\$link\""
}

fail_and_rollback() {
    local stage="$1"
    log "---------------------------------------------------"
    log "FATAL ERROR: Deployment failed at stage: $stage"

    log "Diagnostics: recent service logs"
    remote_exec "sudo journalctl -u '$APP_SERVICE' -n 50 --no-pager 2>/dev/null || true"

    if [[ "$FRONTEND_SYMLINK_SWAPPED" == true && -n "$CURRENT_FRONTEND_TARGET" ]]; then
        log "Rolling back frontend symlink to: $CURRENT_FRONTEND_TARGET"
        swap_remote_symlink "$REMOTE_FRONTEND_LINK" "$CURRENT_FRONTEND_TARGET" >/dev/null 2>&1 \
            || log "WARNING: frontend symlink rollback failed; restore $REMOTE_FRONTEND_LINK manually."
    fi

    if [[ "$BACKEND_SYMLINK_SWAPPED" == true && -n "$CURRENT_BACKEND_TARGET" ]]; then
        log "Rolling back backend symlink to: $CURRENT_BACKEND_TARGET"
        swap_remote_symlink "$REMOTE_BACKEND_LINK" "$CURRENT_BACKEND_TARGET" >/dev/null 2>&1 \
            || log "WARNING: backend symlink rollback failed; restore $REMOTE_BACKEND_LINK manually."
    fi

    if [[ "$BACKEND_SYMLINK_SWAPPED" == true ]]; then
        # Repointing the symlink does not move code already loaded in memory.
        log "Restarting $APP_SERVICE so it serves the rolled-back release."
        remote_exec "sudo systemctl restart '$APP_SERVICE'" || log "WARNING: $APP_SERVICE restart after rollback failed."
    fi
    if [[ "$FRONTEND_SYMLINK_SWAPPED" == true ]]; then
        remote_exec "sudo systemctl reload '$WEB_SERVICE'" >/dev/null 2>&1 || true
    fi
    log "---------------------------------------------------"
    exit 1
}

build_frontend_locally() {
    log "Building frontend locally..."
    [[ -n "$BUILD_FRONTEND_CMD" ]] || die "BUILD_FRONTEND_CMD is empty; cannot build frontend"
    ( cd "$LOCAL_REPO_ROOT" && bash -c "$BUILD_FRONTEND_CMD" ) || fail_and_rollback "Local frontend build"
    [[ -d "$LOCAL_REPO_ROOT/$LOCAL_BUILD_DIR" ]] \
        || fail_and_rollback "Frontend build directory missing after build: $LOCAL_BUILD_DIR"
    log "Frontend build complete: $LOCAL_BUILD_DIR"
}

build_backend_locally() {
    if [[ -z "$BUILD_BACKEND_CMD" ]]; then
        log "No local backend build command configured; shipping backend source as-is."
        return 0
    fi
    log "Building backend locally..."
    ( cd "$LOCAL_REPO_ROOT" && bash -c "$BUILD_BACKEND_CMD" ) || fail_and_rollback "Local backend build"
    log "Backend build complete."
}

stage_release_dirs() {
    if [[ "$FRONTEND_ONLY" == true ]]; then
        remote_exec "mkdir -p '$FRONTEND_TARGET_DIR'" || fail_and_rollback "Frontend target dir"
    else
        remote_exec "mkdir -p '$FRONTEND_TARGET_DIR' '$BACKEND_TARGET_DIR'" \
            || fail_and_rollback "Release target dirs"
    fi
    log "Staged release directory: $RELEASE_DIR"
}

sync_frontend() {
    rsync -av --delete --quiet \
        "$LOCAL_REPO_ROOT/$LOCAL_BUILD_DIR/" \
        "${DEPLOY_USER}@${DEPLOY_HOST}:${FRONTEND_TARGET_DIR}/" \
        || fail_and_rollback "Rsync frontend build"
    log "Frontend build synced to $RELEASE_DIR."
}

setup_frontend_env() {
    if [[ -f "$LOCAL_REPO_ROOT/$FRONTEND_ENV_FILE" ]]; then
        log "Copying frontend environment file..."
        rsync -av --quiet \
            "$LOCAL_REPO_ROOT/$FRONTEND_ENV_FILE" \
            "${DEPLOY_USER}@${DEPLOY_HOST}:${FRONTEND_TARGET_DIR}/.env" \
            || fail_and_rollback "Sync frontend environment file"
    fi
}

sync_backend() {
    log "Syncing backend source..."
    rsync -av --delete --quiet \
        --exclude='node_modules/' \
        --exclude='.git/' \
        --exclude='coverage/' \
        --exclude='.env' \
        --exclude='.env.production' \
        --exclude='*.log' \
        "$LOCAL_REPO_ROOT/$LOCAL_BACKEND_DIR/" \
        "${DEPLOY_USER}@${DEPLOY_HOST}:${BACKEND_TARGET_DIR}/" \
        || fail_and_rollback "Rsync backend source"

    if [[ -f "$LOCAL_REPO_ROOT/$BACKEND_ENV_FILE" ]]; then
        log "Copying backend environment file..."
        rsync -av --quiet --chmod=F600 \
            "$LOCAL_REPO_ROOT/$BACKEND_ENV_FILE" \
            "${DEPLOY_USER}@${DEPLOY_HOST}:${BACKEND_TARGET_DIR}/.env" \
            || fail_and_rollback "Sync backend environment file"
    fi

    if [[ -n "$REMOTE_INSTALL_CMD" ]]; then
        log "Installing backend dependencies..."
        remote_exec "cd '$BACKEND_TARGET_DIR' && $REMOTE_INSTALL_CMD" \
            || fail_and_rollback "Backend dependency install"
    fi
    log "Backend source synced to $RELEASE_DIR."
}

write_release_manifest() {
    local manifest="$REMOTE_RELEASES_DIR/$BUILD_DIR_NAME.json"
    local deployer mode dirty=false override reason ci
    deployer="$(json_escape "$RELEASE_OPERATOR")"
    [[ -n "$RELEASE_DIRTY_PATHS" ]] && dirty=true
    [[ "$FRONTEND_ONLY" == true ]] && mode="frontend-only" || mode="full"
    override="${RELEASE_OVERRIDE:-none}"
    reason="$(json_escape "$RELEASE_OVERRIDE_REASON")"
    ci="$(json_escape "$RELEASE_CHECKS_SUMMARY")"

    printf '{\n  "build": "%s",\n  "sha": "%s",\n  "branch": "%s",\n  "describe": "%s",\n  "dirty": %s,\n  "mode": "%s",\n  "deployed_at": "%s",\n  "deployed_by": "%s",\n  "gate": "%s",\n  "override": "%s",\n  "override_reason": "%s",\n  "ci": "%s"\n}\n' \
        "$BUILD_DIR_NAME" "$RELEASE_SHA" "$RELEASE_BRANCH" "$RELEASE_DESCRIBE" "$dirty" \
        "$mode" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$deployer" "$RELEASE_GATE_VERDICT" \
        "$override" "$reason" "$ci" \
        | ssh "${DEPLOY_USER}@${DEPLOY_HOST}" "mkdir -p '$REMOTE_RELEASES_DIR' && cat > '$manifest'" \
        || log "WARNING: Could not write release manifest (non-fatal): $manifest"
    log "Release manifest: releases/$BUILD_DIR_NAME.json (sha ${RELEASE_SHA:0:12}, gate=$RELEASE_GATE_VERDICT)"
}

run_migrations() {
    log "Running idempotent database migrations..."

    if [[ ! -d "$LOCAL_REPO_ROOT/$LOCAL_MIGRATIONS_DIR" ]]; then
        log "No migrations directory at $LOCAL_MIGRATIONS_DIR; skipping database migrations."
        return 0
    fi

    rsync -av --quiet \
        "$LOCAL_REPO_ROOT/$LOCAL_MIGRATIONS_DIR/" \
        "${DEPLOY_USER}@${DEPLOY_HOST}:${BACKEND_TARGET_DIR}/migrations/" \
        || fail_and_rollback "Rsync migrations"

    remote_exec "sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -q -c \"CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());\"" \
        || fail_and_rollback "Create schema_migrations"

    remote_exec "cd '$BACKEND_TARGET_DIR/migrations' && if [ -f .applied-baseline ]; then while IFS= read -r m; do [ -n \"\$m\" ] && sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -q -c \"INSERT INTO schema_migrations(filename) VALUES ('\$m') ON CONFLICT DO NOTHING;\"; done < .applied-baseline; fi" \
        || fail_and_rollback "Baseline schema_migrations"

    remote_exec "cd '$BACKEND_TARGET_DIR/migrations' && for f in \$(ls *.sql 2>/dev/null | sort); do
        applied=\$(sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -tAc \"SELECT 1 FROM schema_migrations WHERE filename='\$f';\")
        if [ \"\$applied\" != \"1\" ]; then
            echo \"  applying \$f\"
            sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -q -v ON_ERROR_STOP=1 --single-transaction -f \"\$f\" || exit 1
            sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -q -c \"INSERT INTO schema_migrations(filename) VALUES ('\$f') ON CONFLICT DO NOTHING;\"
        fi
    done" || fail_and_rollback "Apply pending migrations"

    if [[ -f "$LOCAL_REPO_ROOT/$LOCAL_OWNERSHIP_SQL" ]]; then
        log "Normalizing database object ownership for '$DB_APP_ROLE'..."
        local owner_rel="${LOCAL_OWNERSHIP_SQL#"$LOCAL_BACKEND_DIR"/}"
        remote_exec "mkdir -p '$BACKEND_TARGET_DIR/$(dirname "$owner_rel")'" \
            || fail_and_rollback "Create ownership SQL dir"
        rsync -av --quiet \
            "$LOCAL_REPO_ROOT/$LOCAL_OWNERSHIP_SQL" \
            "${DEPLOY_USER}@${DEPLOY_HOST}:${BACKEND_TARGET_DIR}/${owner_rel}" \
            || fail_and_rollback "Rsync ownership SQL"
        remote_exec "sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -q -v ON_ERROR_STOP=1 \
            -v app_role='$DB_APP_ROLE' \
            -f '$BACKEND_TARGET_DIR/${owner_rel}'" \
            || fail_and_rollback "Normalize object ownership"
    fi

    local unreadable
    unreadable=$(remote_exec "sudo -u '$DB_MIGRATION_USER' psql -d '$DB_NAME' -tAc \"
        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p')
          AND NOT has_table_privilege('$DB_APP_ROLE', c.oid, 'SELECT')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype='e');\"")
    unreadable=$(echo "$unreadable" | tr -d '[:space:]')
    if [[ "$unreadable" != "0" ]]; then
        fail_and_rollback "Ownership verification - ${unreadable:-unknown} table(s) unreadable by $DB_APP_ROLE"
    fi

    MIGRATIONS_APPLIED=true
    log "Migrations applied and ownership verified for '$DB_APP_ROLE'."
}

apply_permissions() {
    log "Applying frontend permissions (${WEB_USER}:${WEB_GROUP}, dirs 755 / files 644)..."
    remote_exec "sudo chown -R '$WEB_USER:$WEB_GROUP' '$FRONTEND_TARGET_DIR'" || fail_and_rollback "Frontend ownership"
    remote_exec "sudo find '$FRONTEND_TARGET_DIR' -type d -exec chmod 755 {} \;" || fail_and_rollback "Frontend directory permissions"
    remote_exec "sudo find '$FRONTEND_TARGET_DIR' -type f -exec chmod 644 {} \;" || fail_and_rollback "Frontend file permissions"

    if [[ "$FRONTEND_ONLY" == true ]]; then
        log "Frontend-only deploy: leaving backend permissions untouched."
        return 0
    fi

    log "Applying backend permissions ($BACKEND_OWNER)..."
    remote_exec "sudo chown -R '$BACKEND_OWNER' '$BACKEND_TARGET_DIR'" || fail_and_rollback "Backend ownership"
    remote_exec "sudo find '$BACKEND_TARGET_DIR' -type d -exec chmod 755 {} \;" || fail_and_rollback "Backend directory permissions"
    remote_exec "sudo find '$BACKEND_TARGET_DIR' -type f -exec chmod 644 {} \;" || fail_and_rollback "Backend file permissions"
    remote_exec "sudo chmod 600 '$BACKEND_TARGET_DIR/.env' 2>/dev/null || true"

    local rel dir
    for rel in $BACKEND_WRITABLE_DIRS; do
        dir="$BACKEND_TARGET_DIR/$rel"
        remote_exec "sudo mkdir -p '$dir' && sudo chown -R '$WEB_USER:$WEB_GROUP' '$dir' && sudo chmod -R 770 '$dir'" \
            || fail_and_rollback "Backend writable directory: $rel"
    done
    log "Permissions applied."
}

update_symlinks() {
    swap_remote_symlink "$REMOTE_FRONTEND_LINK" "$FRONTEND_TARGET_DIR" \
        || fail_and_rollback "Frontend symlink swap"
    FRONTEND_SYMLINK_SWAPPED=true
    log "Frontend symlink updated: $REMOTE_FRONTEND_LINK -> $FRONTEND_TARGET_DIR"

    if [[ "$FRONTEND_ONLY" != true ]]; then
        swap_remote_symlink "$REMOTE_BACKEND_LINK" "$BACKEND_TARGET_DIR" \
            || fail_and_rollback "Backend symlink swap"
        BACKEND_SYMLINK_SWAPPED=true
        log "Backend symlink updated: $REMOTE_BACKEND_LINK -> $BACKEND_TARGET_DIR"
    fi
}

reload_services() {
    if [[ -n "$WEB_CONFIG_TEST_CMD" ]]; then
        remote_exec "$WEB_CONFIG_TEST_CMD" || fail_and_rollback "Web server config test"
    fi

    if [[ "$FRONTEND_ONLY" == true ]]; then
        remote_exec "sudo systemctl reload '$WEB_SERVICE'" || fail_and_rollback "Reload $WEB_SERVICE"
        log "Services reloaded (backend left running for frontend-only deploy)."
        return 0
    fi

    remote_exec "sudo systemctl restart '$APP_SERVICE'" || fail_and_rollback "Restart $APP_SERVICE"

    if [[ "$ENABLE_WORKER_SERVICE" == true && -n "$WORKER_SERVICE" ]]; then
        remote_exec "sudo systemctl try-restart '$WORKER_SERVICE'" || log "WARNING: Failed to restart $WORKER_SERVICE (non-fatal)."
    fi

    remote_exec "sudo systemctl reload '$WEB_SERVICE'" || fail_and_rollback "Reload $WEB_SERVICE"
    log "Services reloaded."
}

health_check_url() {
    local label="$1" url="$2" retries="$3" delay="$4" allow_codes="$5"
    local attempt status tmp_body
    log "Running $label health check (${url})..."
    sleep 2
    for (( attempt = 1; attempt <= retries; attempt++ )); do
        tmp_body=$(mktemp)
        status=$(curl -sSL -m 10 -w "%{http_code}" -o "$tmp_body" "$url" || echo "curl_error")
        if [[ ",$allow_codes," == *",$status,"* ]]; then
            log "$label health check passed (HTTP $status)."
            rm -f "$tmp_body"
            return 0
        fi
        log "WARNING: $label check attempt $attempt/$retries failed (HTTP $status). Preview: $(head -n 3 "$tmp_body" | tr '\n' ' ')"
        rm -f "$tmp_body"
        sleep "$delay"
    done
    return 1
}

health_check_backend() {
    health_check_url "Backend" "$HEALTH_BACKEND_URL" "$HEALTH_RETRIES" "$HEALTH_DELAY_SECONDS" "200" \
        || fail_and_rollback "Backend health check"
}

health_check_frontend() {
    health_check_url "Frontend" "$HEALTH_FRONTEND_URL" "$HEALTH_RETRIES" "$HEALTH_DELAY_SECONDS" "200,301,302,307,308" \
        || fail_and_rollback "Frontend health check"
}

prune_old_releases() {
    local protect
    protect=$(ssh "${DEPLOY_USER}@${DEPLOY_HOST}" \
        "readlink -f '$REMOTE_FRONTEND_LINK'; readlink -f '$REMOTE_BACKEND_LINK'" 2>/dev/null | tr '\n' ' ' || true)
    protect="$protect ${CURRENT_FRONTEND_TARGET:-} ${CURRENT_BACKEND_TARGET:-}"

    ssh "${DEPLOY_USER}@${DEPLOY_HOST}" \
        "KEEP='$KEEP_RELEASES' BASE='$REMOTE_RELEASES_DIR' PROTECT='$protect' bash -s" <<'REMOTE' 2>&1 | tee -a "$LOG_FILE" \
        || log "WARNING: Release pruning failed (non-fatal)."
cd "$BASE" 2>/dev/null || exit 0
n=0; removed=0; freed=0
while IFS= read -r d; do
    [ -n "$d" ] || continue
    case "$d" in *.json) continue ;; esac
    n=$((n + 1))
    [ "$n" -le "$KEEP" ] && continue
    p="$BASE/$d"; skip=
    for k in $PROTECT; do
        case "$k" in
            "$p"|"$p"/*) skip=1 ;;
        esac
    done
    [ -n "$skip" ] && continue
    freed=$((freed + $(sudo du -sm -- "$p" | cut -f1)))
    sudo rm -rf --one-file-system -- "$p" && removed=$((removed + 1))
done < <(ls -1t)
echo "Pruned releases: removed $removed, kept newest $KEEP, freed ${freed}MB"
REMOTE
}

run_frontend_only() {
    build_frontend_locally
    stage_release_dirs
    write_release_manifest
    sync_frontend
    setup_frontend_env
    apply_permissions
    update_symlinks
    reload_services
    health_check_frontend
    prune_old_releases
    log "FRONTEND-ONLY DEPLOYMENT SUCCESSFUL (${BUILD_DIR_NAME})."
    log "Backend untouched: $REMOTE_BACKEND_LINK still points at ${CURRENT_BACKEND_TARGET:-<none>}."
}

run_full_deploy() {
    log "Starting FULL deployment: ${BUILD_DIR_NAME}"
    build_frontend_locally
    build_backend_locally
    stage_release_dirs
    write_release_manifest
    sync_frontend
    setup_frontend_env
    sync_backend
    run_migrations
    apply_permissions
    update_symlinks
    reload_services
    health_check_backend
    health_check_frontend
    prune_old_releases
    log "DEPLOYMENT SUCCESSFUL (${BUILD_DIR_NAME}, sha ${RELEASE_SHA:0:12})."
    log "Symlinks: $REMOTE_FRONTEND_LINK -> $FRONTEND_TARGET_DIR; $REMOTE_BACKEND_LINK -> $BACKEND_TARGET_DIR"
}

main() {
    trap cleanup EXIT
    trap 'on_signal INT' INT
    trap 'on_signal TERM' TERM

    validate_local_environment
    collect_release_provenance
    verify_release_provenance
    check_ssh_connectivity

    BUILD_DIR_NAME="${BUILD_BASE_ID}$(get_next_build_suffix "$BUILD_BASE_ID")"
    RELEASE_DIR="$REMOTE_RELEASES_DIR/$BUILD_DIR_NAME"
    FRONTEND_TARGET_DIR="$RELEASE_DIR/frontend"
    BACKEND_TARGET_DIR="$RELEASE_DIR/backend"

    fetch_current_targets

    if [[ "$FRONTEND_ONLY" == true ]]; then
        run_frontend_only
    else
        run_full_deploy
    fi
}

main "$@"

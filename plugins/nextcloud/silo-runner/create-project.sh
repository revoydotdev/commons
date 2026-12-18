#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# create-project.sh - provision the Nextcloud side of a Commons project silo.
#
# Creates or reconciles, idempotently, a project group set, a Circle, a
# Collectives collective, a Groupfolder mounted at the collective name, and a
# Talk group room named "<NAME> – Chat". After provisioning it runs a
# verification phase that fails closed if any resource or binding is missing.
#
# Invocation (used by spool-runner.sh):
#   create-project.sh NAME SLUG GROUP_LIST
#   create-project.sh --name NAME --slug SLUG --groups GROUP_LIST
#
# Exit codes:
#   0   provisioned and verified
#   64  argument validation failed (nothing was changed)
#   77  refused: not running as the configured Nextcloud user
#   70  Nextcloud occ command not found
#   1   provisioning or verification failed
#
# All names/prefixes/paths are configurable through environment variables (see
# /etc/commons/silo-runner.env or README.md). Set COMMONS_DRY_RUN=1 to print the
# planned occ commands without changing anything.

set -euo pipefail
export LC_ALL=C
umask 022

DRY_RUN="${COMMONS_DRY_RUN:-0}"
NEXTCLOUD_ROOT="${COMMONS_NEXTCLOUD_ROOT:-/var/www/nextcloud}"
PHP_BIN="${COMMONS_PHP_BIN:-php}"
OCC_COMMAND="${COMMONS_OCC_COMMAND:-$PHP_BIN $NEXTCLOUD_ROOT/occ}"
read -r -a OCC_PREFIX <<< "$OCC_COMMAND"
OCC_CMD="${OCC_PREFIX[0]}"

PROJECT_GROUP_PREFIX="${COMMONS_PROJECT_GROUP_PREFIX:-proj-}"
CAPABILITY_GROUP_PREFIX="${COMMONS_CAPABILITY_GROUP_PREFIX:-cap-}"
ACTIVE_TIER_GROUP_PREFIX="${COMMONS_ACTIVE_TIER_GROUP_PREFIX:-tier-active-}"
ADMIN_GROUP="${COMMONS_ADMIN_GROUP:-org-admins}"
MEMBER_GROUP="${COMMONS_MEMBERS_GROUP:-org-members}"
PROJECT_ADMIN_GROUP="${COMMONS_PROJECT_ADMIN_GROUP:-${PROJECT_GROUP_PREFIX}admin}"

COLLECTIVE_PREFIX="${COMMONS_COLLECTIVE_PREFIX:-}"
GROUPFOLDER_PREFIX="${COMMONS_GROUPFOLDER_PREFIX:-}"
TALK_ROOM_SUFFIX="${COMMONS_TALK_ROOM_SUFFIX:- – Chat}"

GROUPFOLDER_ADMIN_PERMS="${COMMONS_GROUPFOLDER_ADMIN_PERMS:-read,write,share,delete,manage}"
GROUPFOLDER_EDIT_PERMS="${COMMONS_GROUPFOLDER_EDIT_PERMS:-read,write,share,delete}"
GROUPFOLDER_READ_PERMS="${COMMONS_GROUPFOLDER_READ_PERMS:-read}"

REQUIRE_NEXTCLOUD_USER="${COMMONS_REQUIRE_NEXTCLOUD_USER:-0}"
NEXTCLOUD_USER="${COMMONS_NEXTCLOUD_USER:-nextcloud}"

log() {
    echo "create-project: $*"
}

warn() {
    echo "create-project: WARNING: $*" >&2
}

die() {
    local code="$1"; shift
    echo "create-project: ERROR: $*" >&2
    exit "$code"
}

usage() {
    cat <<'EOF'
Usage: create-project.sh NAME SLUG GROUP_LIST
       create-project.sh --name NAME --slug SLUG --groups GROUP_LIST

Provision a Commons project silo in Nextcloud (groups, Circle, Collective,
Groupfolder, Talk room) and verify the result.

  NAME        Display name, 1-80 chars of letters, digits, space, . _ & ' -
  SLUG        Lowercase kebab-case project identifier (2-48 chars)
  GROUP_LIST  Comma-separated groups (1-6). Must include proj-<slug>.

Configure prefixes, paths, and Talk room naming via environment variables:
COMMONS_NEXTCLOUD_ROOT, COMMONS_PHP_BIN, COMMONS_OCC_COMMAND,
COMMONS_PROJECT_GROUP_PREFIX, COMMONS_CAPABILITY_GROUP_PREFIX,
COMMONS_ACTIVE_TIER_GROUP_PREFIX, COMMONS_ADMIN_GROUP, COMMONS_MEMBERS_GROUP,
COMMONS_PROJECT_ADMIN_GROUP, COMMONS_COLLECTIVE_PREFIX, COMMONS_GROUPFOLDER_PREFIX,
COMMONS_TALK_ROOM_SUFFIX, COMMONS_DRY_RUN, COMMONS_REQUIRE_NEXTCLOUD_USER.
EOF
}

NAME=""
SLUG=""
GROUP_LIST=""
ARG_MODE=""

while (( $# > 0 )); do
    case "$1" in
        --help|-h)
            usage
            exit 0
            ;;
        --name|--slug|--groups)
            [[ $# -ge 2 ]] || die 64 "$1 requires a value"
            case "$1" in
                --name) [[ -z "$NAME" ]] || die 64 "--name given twice"; NAME="$2" ;;
                --slug) [[ -z "$SLUG" ]] || die 64 "--slug given twice"; SLUG="$2" ;;
                --groups) [[ -z "$GROUP_LIST" ]] || die 64 "--groups given twice"; GROUP_LIST="$2" ;;
            esac
            [[ "$ARG_MODE" == "" || "$ARG_MODE" == "flags" ]] || die 64 "cannot mix positional and flag arguments"
            ARG_MODE="flags"
            shift 2
            ;;
        -*)
            die 64 "unknown option: $1"
            ;;
        *)
            [[ "$ARG_MODE" == "" || "$ARG_MODE" == "positional" ]] || die 64 "cannot mix positional and flag arguments"
            ARG_MODE="positional"
            if [[ -z "$NAME" ]]; then
                NAME="$1"
            elif [[ -z "$SLUG" ]]; then
                SLUG="$1"
            elif [[ -z "$GROUP_LIST" ]]; then
                GROUP_LIST="$1"
            else
                die 64 "unexpected extra argument: $1"
            fi
            shift
            ;;
    esac
done

for arg in "$NAME" "$SLUG" "$GROUP_LIST"; do
    [[ -n "$arg" ]] || die 64 "expected NAME, SLUG, and GROUP_LIST"
    [[ "$arg" != -* ]] || die 64 "argument may not start with '-': $arg"
done

SLUG_RE='^[a-z0-9]+(-[a-z0-9]+)*$'
[[ "$SLUG" =~ $SLUG_RE ]] || die 64 "SLUG must match ^[a-z0-9]+(-[a-z0-9]+)*$"
(( ${#SLUG} >= 2 && ${#SLUG} <= 48 )) || die 64 "SLUG length must be 2-48"
[[ "$SLUG" != "admin" && "$SLUG" != "superadmin" ]] || die 64 "SLUG '$SLUG' is reserved"

NAME_RE="^[A-Za-z0-9 ._&'-]{1,80}$"
[[ "$NAME" =~ $NAME_RE ]] || die 64 "NAME must be 1-80 chars of [A-Za-z0-9 ._&'-]"

if (( REQUIRE_NEXTCLOUD_USER == 1 )) && [[ "$(id -un)" != "$NEXTCLOUD_USER" ]]; then
    die 77 "refusing to run as '$(id -un)'; must be invoked as user $NEXTCLOUD_USER"
fi

if [[ "$DRY_RUN" != "1" ]] && ! command -v "$OCC_CMD" >/dev/null 2>&1; then
    die 70 "Nextcloud occ command not found: $OCC_COMMAND"
fi

GROUPS_ALL_RE='^[a-z0-9-]+(,[a-z0-9-]+)*$'
[[ "$GROUP_LIST" =~ $GROUPS_ALL_RE ]] || die 64 "GROUP_LIST must be comma-separated with no empty items"
IFS=',' read -r -a REQUEST_GROUPS <<< "$GROUP_LIST"
(( ${#REQUEST_GROUPS[@]} >= 1 && ${#REQUEST_GROUPS[@]} <= 6 )) || die 64 "GROUP_LIST must have 1-6 entries"

is_prefixed_group() {
    local group="$1" prefix="$2" rest
    [[ "$group" == "$prefix"?* ]] || return 1
    rest="${group#"$prefix"}"
    [[ "$rest" =~ ^[a-z0-9-]+$ ]]
}

PROJECT_GROUP="${PROJECT_GROUP_PREFIX}${SLUG}"
[[ "$PROJECT_GROUP" =~ ^[a-z0-9-]+$ ]] || die 64 "project group name contains unsupported characters: $PROJECT_GROUP"

HAS_PROJECT=0
declare -A SEEN_GROUPS=()
for group in "${REQUEST_GROUPS[@]}"; do
    if [[ -n "${SEEN_GROUPS[$group]:-}" ]]; then
        die 64 "duplicate group in GROUP_LIST: $group"
    fi
    SEEN_GROUPS[$group]=1

    if [[ "$group" == "$PROJECT_ADMIN_GROUP" ]]; then
        die 64 "GROUP_LIST may not contain the global-admin group $group (the script attaches it itself)"
    fi
    if [[ "$group" == "$ADMIN_GROUP" || "$group" == "$MEMBER_GROUP" ]]; then
        continue
    fi
    [[ "$group" =~ ^[a-z0-9-]+$ ]] || die 64 "group '$group' is not an allowed group name"
    if is_prefixed_group "$group" "$PROJECT_GROUP_PREFIX"; then
        if [[ "$group" == "$PROJECT_GROUP" ]]; then
            HAS_PROJECT=1
        fi
    elif is_prefixed_group "$group" "$CAPABILITY_GROUP_PREFIX"; then
        :
    elif is_prefixed_group "$group" "$ACTIVE_TIER_GROUP_PREFIX"; then
        [[ "$group" == "${ACTIVE_TIER_GROUP_PREFIX}${SLUG}" ]] \
            || die 64 "active tier group must match ${ACTIVE_TIER_GROUP_PREFIX}${SLUG}"
    else
        die 64 "group '$group' is not an allowed group name (expected $PROJECT_GROUP_PREFIX..., $CAPABILITY_GROUP_PREFIX..., $ACTIVE_TIER_GROUP_PREFIX..., $ADMIN_GROUP, or $MEMBER_GROUP)"
    fi
done
(( HAS_PROJECT == 1 )) || die 64 "GROUP_LIST must contain $PROJECT_GROUP"

CIRCLE_NAME="${PROJECT_GROUP}"
COLLECTIVE_NAME="${COLLECTIVE_PREFIX}${NAME}"
GROUPFOLDER_NAME="${GROUPFOLDER_PREFIX}${NAME}"
TALK_ROOM_NAME="${NAME}${TALK_ROOM_SUFFIX}"

declare -a ALL_GROUPS=()
declare -A ALL_SEEN=()
add_all_group() {
    local group="$1"
    [[ -n "${ALL_SEEN[$group]:-}" ]] && return 0
    ALL_SEEN[$group]=1
    ALL_GROUPS+=("$group")
}
for group in "${REQUEST_GROUPS[@]}"; do add_all_group "$group"; done
add_all_group "$PROJECT_ADMIN_GROUP"

log "validate ok (name=$NAME slug=$SLUG project_group=$PROJECT_GROUP circle=$CIRCLE_NAME collective=$COLLECTIVE_NAME talk_room=$TALK_ROOM_NAME)"
if [[ "$DRY_RUN" == "1" ]]; then
    log "DRY RUN active - no Nextcloud commands will be executed"
fi

# --- occ helpers --------------------------------------------------------------
occ_planned() {
    printf 'create-project: [dry-run] occ'
    printf ' %q' "$@"
    printf '\n'
}

occ() {
    if [[ "$DRY_RUN" == "1" ]]; then
        occ_planned "$@"
        return 0
    fi
    "${OCC_PREFIX[@]}" "$@"
}

occ_query() {
    if [[ "$DRY_RUN" == "1" ]]; then
        printf '[]'
        return 0
    fi
    "${OCC_PREFIX[@]}" "$@" 2>/dev/null || true
}

json_query() {
    # Read JSON from stdin and run a Python expression bound to data, arg, arg2.
    local expr="$1" arg="${2:-}" arg2="${3:-}"
    if ! command -v python3 >/dev/null 2>&1; then
        return 2
    fi
    python3 -c '
import json, sys
expr = sys.argv[1]
arg = sys.argv[2]
arg2 = sys.argv[3]
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(2)
try:
    result = eval(expr, {"data": data, "arg": arg, "arg2": arg2})
except Exception:
    sys.exit(2)
if isinstance(result, bool):
    sys.exit(0 if result else 1)
if result is None:
    sys.exit(1)
print(result)
' "$expr" "$arg" "$arg2"
}

occ_output_contains_literal() {
    local output="$1" needle="$2"
    grep -qF -- "$needle" <<< "$output"
}

group_exists() {
    local group="$1" listing
    listing=$(occ_query group:list --output=json)
    json_query 'arg in data if isinstance(data, list) else (arg in data if isinstance(data, dict) else False)' "$group" <<< "$listing" >/dev/null 2>&1 && return 0
    occ_output_contains_literal "$listing" "$group"
}

circle_exists() {
    local name="$1" listing
    listing=$(occ_query circles:list --output=json)
    json_query 'any(isinstance(v, dict) and any(str(v.get(f, "")) == arg for f in ("id","circle_id","name","displayName","uid")) for v in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])))' "$name" <<< "$listing" >/dev/null 2>&1 && return 0
    occ_output_contains_literal "$listing" "$name"
}

collective_exists() {
    local name="$1" circle="$2" listing
    listing=$(occ_query collectives:list --output=json)
    json_query 'any(isinstance(v, dict) and (str(v.get("name","")) == arg or str(v.get("circleId","")) == arg or str(v.get("circle","")) == arg) for v in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])))' "$name" <<< "$listing" >/dev/null 2>&1 && return 0
    json_query 'any(isinstance(v, dict) and (str(v.get("circleId","")) == arg or str(v.get("circle","")) == arg) for v in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])))' "$circle" <<< "$listing" >/dev/null 2>&1 && return 0
    occ_output_contains_literal "$listing" "$name"
}

groupfolder_id() {
    local name="$1" listing
    listing=$(occ_query groupfolders:list --output=json)
    json_query 'next((str(v.get("id", k)) for k, v in (data.items() if isinstance(data, dict) else []) if isinstance(v, dict) and str(v.get("mount_point", v.get("name", ""))) == arg), None)' "$name" <<< "$listing" 2>/dev/null && return 0
    json_query 'next((str(v.get("id", "")) for v in (data if isinstance(data, list) else []) if isinstance(v, dict) and str(v.get("mount_point", v.get("name", ""))) == arg), None)' "$name" <<< "$listing" 2>/dev/null && return 0
    listing=$(occ_query groupfolders:list)
    awk -v n="$name" '$0 ~ n {for (i = 1; i <= NF; i++) if ($i ~ /^[0-9]+$/) {print $i; exit}}' <<< "$listing"
}

groupfolder_has_group() {
    local folder_id="$1" group="$2" listing
    listing=$(occ_query groupfolders:list --output=json)
    json_query '
((entry := (next((v for k, v in data.items() if isinstance(v, dict) and str(v.get("id", k)) == arg), None) if isinstance(data, dict) else next((v for v in data if isinstance(v, dict) and str(v.get("id", "")) == arg), None))) is not None and isinstance(entry.get("groups"), dict) and arg2 in entry.get("groups") and entry.get("groups", {}).get(arg2) not in (None, "", 0, "0"))
' "$folder_id" "$group" <<< "$listing" >/dev/null 2>&1
}

talk_room_token() {
    local name="$1" listing
    listing=$(occ_query talk:room:list --output=json)
    json_query 'next((str(v.get("token", v.get("id", ""))) for v in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])) if isinstance(v, dict) and str(v.get("name", "")) == arg and (v.get("token") or v.get("id"))), None)' "$name" <<< "$listing" 2>/dev/null && return 0
    listing=$(occ_query talk:room:list)
    awk -v n="$name" 'index($0, n) {print $1; exit}' <<< "$listing"
}

talk_room_has_group() {
    local token="$1" group="$2" listing
    listing=$(occ_query talk:room:participants "$token" --output=json)
    if [[ -n "$listing" && "$listing" != "[]" ]]; then
        if json_query 'any(isinstance(v, dict) and any(str(v.get(f, "")) == arg2 for f in ("group","groupId","id","participantId","name")) for v in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])))' "$token" "$group" <<< "$listing" >/dev/null 2>&1; then
            return 0
        fi
    fi
    listing=$(occ_query talk:room:list --output=json)
    if json_query 'any(isinstance(r, dict) and str(r.get("token", r.get("id", ""))) == arg and ((isinstance(r.get("groups"), dict) and arg2 in r.get("groups")) or (isinstance(r.get("groups"), list) and arg2 in r.get("groups")) or any(isinstance(p, dict) and any(str(p.get(f, "")) == arg2 for f in ("group","groupId","id","participantId")) for p in (r.get("participants") or []))) for r in (data if isinstance(data, list) else (data.values() if isinstance(data, dict) else [])))' "$token" "$group" <<< "$listing" >/dev/null 2>&1; then
        return 0
    fi
    listing=$(occ_query talk:room:list)
    occ_output_contains_literal "$listing" "$group"
}

# --- provisioning -------------------------------------------------------------
ensure_group() {
    local group="$1"
    if [[ "$DRY_RUN" != "1" ]] && group_exists "$group"; then
        log "group exists: $group"
        return 0
    fi
    if occ group:add "$group" >/dev/null; then
        log "created group: $group"
    elif [[ "$DRY_RUN" == "1" ]] || group_exists "$group"; then
        log "group ready: $group"
    else
        return 1
    fi
}

ensure_circle() {
    if [[ "$DRY_RUN" != "1" ]] && circle_exists "$CIRCLE_NAME"; then
        log "circle exists: $CIRCLE_NAME"
    else
        if ! occ circles:create "$CIRCLE_NAME"; then
            [[ "$DRY_RUN" == "1" ]] || circle_exists "$CIRCLE_NAME" || return 1
        fi
        log "circle ready: $CIRCLE_NAME"
    fi

    local group
    for group in "${ALL_GROUPS[@]}"; do
        if occ circles:add "$CIRCLE_NAME" "$group" >/dev/null 2>&1; then
            log "circle member group ensured: $CIRCLE_NAME <- $group"
        elif [[ "$DRY_RUN" == "1" ]]; then
            log "circle member group planned: $CIRCLE_NAME <- $group"
        else
            warn "could not add group '$group' to circle '$CIRCLE_NAME' (it may already be a member)"
        fi
    done
}

ensure_collective() {
    if [[ "$DRY_RUN" != "1" ]] && collective_exists "$COLLECTIVE_NAME" "$CIRCLE_NAME"; then
        log "collective exists: $COLLECTIVE_NAME"
        return 0
    fi
    if occ collectives:create "$COLLECTIVE_NAME" --circle="$CIRCLE_NAME"; then
        log "created collective: $COLLECTIVE_NAME (circle $CIRCLE_NAME)"
        return 0
    fi
    if [[ "$DRY_RUN" != "1" ]] && collective_exists "$COLLECTIVE_NAME" "$CIRCLE_NAME"; then
        log "collective ready: $COLLECTIVE_NAME"
        return 0
    fi
    if [[ "$DRY_RUN" == "1" ]]; then
        occ collectives:create "$COLLECTIVE_NAME"
        return 0
    fi
    if occ collectives:create "$COLLECTIVE_NAME"; then
        log "created collective: $COLLECTIVE_NAME"
        return 0
    fi
    collective_exists "$COLLECTIVE_NAME" "$CIRCLE_NAME"
}

groupfolder_permissions_for() {
    local group="$1"
    if [[ "$group" == "$PROJECT_ADMIN_GROUP" || "$group" == "$ADMIN_GROUP" ]]; then
        printf '%s' "$GROUPFOLDER_ADMIN_PERMS"
    elif [[ "$group" == "$PROJECT_GROUP" || "$group" == "$MEMBER_GROUP" ]]; then
        printf '%s' "$GROUPFOLDER_EDIT_PERMS"
    else
        printf '%s' "$GROUPFOLDER_READ_PERMS"
    fi
}

ensure_groupfolder() {
    local folder_id=""
    if [[ "$DRY_RUN" != "1" ]]; then
        folder_id=$(groupfolder_id "$GROUPFOLDER_NAME" || true)
    fi
    if [[ -n "$folder_id" ]]; then
        log "groupfolder exists: $GROUPFOLDER_NAME (id=$folder_id)"
    else
        if ! occ groupfolders:create "$GROUPFOLDER_NAME"; then
            if [[ "$DRY_RUN" == "1" ]]; then
                folder_id="DRY-RUN"
            else
                folder_id=$(groupfolder_id "$GROUPFOLDER_NAME" || true)
                [[ -n "$folder_id" ]] || return 1
            fi
        else
            log "created groupfolder: $GROUPFOLDER_NAME"
            if [[ "$DRY_RUN" != "1" ]]; then
                folder_id=$(groupfolder_id "$GROUPFOLDER_NAME" || true)
                [[ -n "$folder_id" ]] || { warn "could not resolve groupfolder id for '$GROUPFOLDER_NAME'"; return 1; }
            else
                folder_id="DRY-RUN"
            fi
        fi
    fi

    local group perms
    for group in "${ALL_GROUPS[@]}"; do
        perms="$(groupfolder_permissions_for "$group")"
        if occ groupfolders:group "$folder_id" "$group" "$perms" >/dev/null 2>&1; then
            log "groupfolder ACL ensured: $GROUPFOLDER_NAME <- $group ($perms)"
        elif occ groupfolders:group "$folder_id" "$group" "--permissions=$perms" >/dev/null 2>&1; then
            log "groupfolder ACL ensured: $GROUPFOLDER_NAME <- $group ($perms)"
        elif [[ "$DRY_RUN" == "1" ]]; then
            log "groupfolder ACL planned: $GROUPFOLDER_NAME <- $group ($perms)"
        else
            warn "could not set groupfolder ACL for '$group' on '$GROUPFOLDER_NAME' (it may already be set)"
        fi
    done
}

ensure_talk_room() {
    local token=""
    if [[ "$DRY_RUN" != "1" ]]; then
        token=$(talk_room_token "$TALK_ROOM_NAME" || true)
    fi
    if [[ -n "$token" ]]; then
        log "talk room exists: $TALK_ROOM_NAME (token=$token)"
    else
        if occ talk:room:create --name "$TALK_ROOM_NAME" --type group --group "$PROJECT_GROUP"; then
            log "created talk room: $TALK_ROOM_NAME"
        elif [[ "$DRY_RUN" == "1" ]]; then
            log "talk room planned: $TALK_ROOM_NAME (group $PROJECT_GROUP)"
        else
            token=$(talk_room_token "$TALK_ROOM_NAME" || true)
            [[ -n "$token" ]] || return 1
        fi
        if [[ "$DRY_RUN" != "1" ]]; then
            token=$(talk_room_token "$TALK_ROOM_NAME" || true)
            [[ -n "$token" ]] || { warn "could not resolve talk room token for '$TALK_ROOM_NAME'"; return 1; }
        else
            token="DRY-RUN"
        fi
    fi

    local group
    for group in "${ALL_GROUPS[@]}"; do
        [[ "$group" == "$PROJECT_GROUP" ]] && continue
        if occ talk:room:add-group "$token" "$group" >/dev/null 2>&1; then
            log "talk room group ensured: $TALK_ROOM_NAME <- $group"
        elif [[ "$DRY_RUN" == "1" ]]; then
            log "talk room group planned: $TALK_ROOM_NAME <- $group"
        else
            warn "could not add group '$group' to talk room '$TALK_ROOM_NAME' (it may already be a participant)"
        fi
    done
}

provision() {
    local group
    for group in "${ALL_GROUPS[@]}"; do
        ensure_group "$group" || die 1 "failed to ensure group $group"
    done
    ensure_circle || die 1 "failed to ensure circle $CIRCLE_NAME"
    ensure_collective || die 1 "failed to ensure collective $COLLECTIVE_NAME"
    ensure_groupfolder || die 1 "failed to ensure groupfolder $GROUPFOLDER_NAME"
    ensure_talk_room || die 1 "failed to ensure talk room $TALK_ROOM_NAME"
}

# --- verification phase -------------------------------------------------------
verify_provisioning() {
    local failures=0
    local group folder_id token listing

    log "verification phase: checking groups, circle, collective, groupfolder, talk room"

    for group in "${ALL_GROUPS[@]}"; do
        if group_exists "$group"; then
            log "  ok group: $group"
        else
            echo "create-project: verification FAILED: missing group $group" >&2
            failures=$((failures + 1))
        fi
    done

    if circle_exists "$CIRCLE_NAME"; then
        log "  ok circle: $CIRCLE_NAME"
    else
        echo "create-project: verification FAILED: missing circle $CIRCLE_NAME" >&2
        failures=$((failures + 1))
    fi

    if collective_exists "$COLLECTIVE_NAME" "$CIRCLE_NAME"; then
        log "  ok collective: $COLLECTIVE_NAME"
    else
        echo "create-project: verification FAILED: missing collective $COLLECTIVE_NAME" >&2
        failures=$((failures + 1))
    fi

    folder_id=$(groupfolder_id "$GROUPFOLDER_NAME" || true)
    if [[ -n "$folder_id" ]]; then
        log "  ok groupfolder: $GROUPFOLDER_NAME (id=$folder_id)"
        for group in "${ALL_GROUPS[@]}"; do
            if groupfolder_has_group "$folder_id" "$group"; then
                log "  ok groupfolder ACL: $group"
            else
                echo "create-project: verification FAILED: groupfolder $GROUPFOLDER_NAME missing group $group" >&2
                failures=$((failures + 1))
            fi
        done
    else
        echo "create-project: verification FAILED: missing groupfolder $GROUPFOLDER_NAME" >&2
        failures=$((failures + 1))
    fi

    token=$(talk_room_token "$TALK_ROOM_NAME" || true)
    if [[ -n "$token" ]]; then
        log "  ok talk room: $TALK_ROOM_NAME (token=$token)"
        for group in "${ALL_GROUPS[@]}"; do
            if talk_room_has_group "$token" "$group"; then
                log "  ok talk room participant group: $group"
            else
                echo "create-project: verification FAILED: talk room $TALK_ROOM_NAME missing group $group" >&2
                failures=$((failures + 1))
            fi
        done
    else
        echo "create-project: verification FAILED: missing talk room $TALK_ROOM_NAME" >&2
        failures=$((failures + 1))
    fi

    if (( failures > 0 )); then
        die 1 "verification failed with $failures missing resource/binding(s)"
    fi
    log "verification passed"
}

provision

if [[ "$DRY_RUN" == "1" ]]; then
    log "DRY RUN complete; verification skipped"
    exit 0
fi

verify_provisioning
log "project provisioned successfully: slug=$SLUG groups=$GROUP_LIST"

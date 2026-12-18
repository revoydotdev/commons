#!/usr/bin/env bash
# Seed the disposable Lemmy test stack. Idempotent: re-running is safe.
#
# Waits for the API, logs in the admin, applies the same site settings as
# apply-site-settings.sh (test values: no captcha, no email verification,
# open registration), registers two test users, creates two communities
# ("sandbox" open, "restricted" mods-only) and makes pf_e2e_mod a mod of
# "restricted". Writes .env.test (gitignored) with the results.
#
# Talks ONLY to the local stack at BASE below. It has no production fallback.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="${COMMONS_TEST_BASE:-http://127.0.0.1:18536}"
API="${BASE}/api/v3"

ADMIN_USER="pf_e2e_admin"
ADMIN_PASS="E2e-Admin-Pass-2026"
MEMBER_USER="pf_e2e_member"
MEMBER_PASS="E2e-Member-Pass-2026"
MOD_USER="pf_e2e_mod"
MOD_PASS="E2e-Mod-Pass-2026"

log() { echo "seed: $*"; }
die() { echo "seed: FATAL: $*" >&2; exit 1; }

# json_get <dotted.path> reads JSON on stdin, prints the value or nothing.
json_get() {
  python3 -c '
import json, sys
v = json.load(sys.stdin)
for k in sys.argv[1].split("."):
    if isinstance(v, dict) and k in v:
        v = v[k]
    else:
        v = None
        break
print("" if v is None else v)
' "$1" 2>/dev/null || true
}

# json_body <key=value>... builds a JSON object; values parse as JSON when they can
# (true/false/numbers), otherwise are strings.
json_body() {
  python3 -c '
import json, sys
out = {}
for pair in sys.argv[1:]:
    k, v = pair.split("=", 1)
    try:
        out[k] = json.loads(v)
    except ValueError:
        out[k] = v
print(json.dumps(out))
' "$@"
}

# api <METHOD> <path> [json-body] [jwt]
# Sets globals (no subshell, so HTTP_CODE and RESP survive): HTTP_CODE, RESP.
api() {
  local method="$1" path="$2" body="${3:-}" jwt="${4:-}" out
  local args=(-s -X "$method" "${API}${path}" -H 'Content-Type: application/json' -w $'\n%{http_code}')
  [ -n "$jwt" ] && args+=(-H "Authorization: Bearer ${jwt}")
  [ -n "$body" ] && args+=(-d "$body")
  out="$(curl "${args[@]}")"
  HTTP_CODE="${out##*$'\n'}"
  RESP="${out%$'\n'*}"
}

# login <user> <pass> -> prints JWT, or nothing on failure
# Lemmy's JWT carries only sub/iss/iat, so two logins for the same user in the same
# second mint an identical token and the second fails with duplicate login_token_pkey.
# Retry once after a pause rather than treating that as "wrong password".
login() {
  local attempt jwt=""
  for attempt in 1 2 3; do
    api POST /user/login "$(json_body "username_or_email=$1" "password=$2")"
    if [ "$HTTP_CODE" = 200 ]; then jwt="$(json_get jwt <<<"$RESP")"; fi
    [ -n "$jwt" ] && break
    sleep 1
  done
  echo "$jwt"
}

# Wait for the stack. Lemmy runs migrations on first boot, which takes a while.
log "waiting for ${API}/site"
ready=0
for _ in $(seq 1 90); do
  if curl -sf -o /dev/null "${API}/site"; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || die "lemmy API never became ready at ${API}"
log "api is up"

# Admin: login and apply site settings.
ADMIN_JWT="$(login "$ADMIN_USER" "$ADMIN_PASS")"
[ -n "$ADMIN_JWT" ] || die "admin login failed (setup block only applies on an empty database)"

# Rate limits are NOT a config.hjson setting in 0.19.20: they live in the
# local_site_rate_limit table and are set through PUT /site as rate_limit_* fields.
# Lemmy's defaults (e.g. 3 registrations/hour) make repeated seed or smoke runs fail
# with rate_limit_error. Lift them for this disposable stack only.
RATE_FIELDS='"rate_limit_message":10000,"rate_limit_message_per_second":1,"rate_limit_post":10000,"rate_limit_post_per_second":1,"rate_limit_register":10000,"rate_limit_register_per_second":1,"rate_limit_image":10000,"rate_limit_image_per_second":1,"rate_limit_comment":10000,"rate_limit_comment_per_second":1,"rate_limit_search":10000,"rate_limit_search_per_second":1'
SITE_BODY='{"registration_mode":"Open","private_instance":true,"federation_enabled":false,"enable_downvotes":false,"require_email_verification":false,"captcha_enabled":false,"default_theme":"commons",'"${RATE_FIELDS}"'}'

api PUT /site "$SITE_BODY" "$ADMIN_JWT"
[ "$HTTP_CODE" = 200 ] || die "PUT /site returned HTTP ${HTTP_CODE}: ${RESP}"
# Verify the PUT response itself, not a follow-up GET: a GET right after the write can
# return a pre-write view (seen on a fresh first boot), which made a correct write look
# like it failed. Same approach as apply-site-settings.sh.
python3 -c '
import json, sys
desired = json.loads(sys.argv[1])
view = json.loads(sys.argv[2], strict=False)["site_view"]
local = view["local_site"]
rate = view.get("local_site_rate_limit") or {}
bad = {}
for k, want in desired.items():
    if k.startswith("rate_limit_"):
        got = rate.get(k[len("rate_limit_"):])
    else:
        got = local.get(k)
    if got != want:
        bad[k] = (want, got)
for k, (want, got) in bad.items():
    print(f"seed: MISMATCH {k}: wanted {want!r}, got {got!r}")
sys.exit(1 if bad else 0)
' "$SITE_BODY" "$RESP" || die "site settings did not converge"
log "site settings applied and verified"

# ensure_user <name> <pass> -> prints the user's JWT
ensure_user() {
  local user="$1" pass="$2" jwt
  jwt="$(login "$user" "$pass")"
  if [ -z "$jwt" ]; then
    api POST /user/register "$(json_body "username=$user" "email=${user}@example.com" "password=$pass" "password_verify=$pass" "show_nsfw=false")"
    if [ "$HTTP_CODE" = 200 ]; then
      # Register already returns a JWT. Use it; a second login here would race the same-second token.
      jwt="$(json_get jwt <<<"$RESP")"
    elif grep -q 'already' <<<"$RESP"; then
      jwt="$(login "$user" "$pass")"
    else
      die "register ${user} failed (HTTP ${HTTP_CODE}): ${RESP}"
    fi
  fi
  [ -n "$jwt" ] || die "could not log in ${user}"
  echo "$jwt"
}

MEMBER_JWT="$(ensure_user "$MEMBER_USER" "$MEMBER_PASS")"
MOD_JWT="$(ensure_user "$MOD_USER" "$MOD_PASS")"
log "users ready: ${MEMBER_USER}, ${MOD_USER}"

person_id_of() {
  api GET /site "" "$1"
  json_get my_user.local_user_view.person.id <<<"$RESP"
}
MEMBER_ID="$(person_id_of "$MEMBER_JWT")"
MOD_ID="$(person_id_of "$MOD_JWT")"
[ -n "$MEMBER_ID" ] && [ -n "$MOD_ID" ] || die "could not resolve person ids"

# ensure_community <name> <title> <restricted true|false> -> prints community id
ensure_community() {
  local name="$1" title="$2" restricted="$3" id
  api GET "/community?name=${name}" "" "$ADMIN_JWT"
  id="$(json_get community_view.community.id <<<"$RESP")"
  if [ -z "$id" ]; then
    api POST /community "$(json_body "name=$name" "title=$title" "nsfw=false" "posting_restricted_to_mods=$restricted")" "$ADMIN_JWT"
    [ "$HTTP_CODE" = 200 ] || die "create community ${name} failed (HTTP ${HTTP_CODE}): ${RESP}"
    id="$(json_get community_view.community.id <<<"$RESP")"
  else
    # Existing: make sure the restriction matches the desired state.
    api PUT /community "$(json_body "community_id=$id" "posting_restricted_to_mods=$restricted")" "$ADMIN_JWT"
    [ "$HTTP_CODE" = 200 ] || die "edit community ${name} failed (HTTP ${HTTP_CODE}): ${RESP}"
  fi
  [ -n "$id" ] || die "no id for community ${name}"
  echo "$id"
}

SANDBOX_ID="$(ensure_community sandbox "Sandbox" false)"
RESTRICTED_ID="$(ensure_community restricted "Restricted (mods post)" true)"
log "communities: sandbox=${SANDBOX_ID} restricted=${RESTRICTED_ID}"

# Make pf_e2e_mod a moderator of "restricted". An existing mod gets an error; ignore only that.
api POST /community/mod "$(json_body "community_id=$RESTRICTED_ID" "person_id=$MOD_ID" "added=true")" "$ADMIN_JWT"
if [ "$HTTP_CODE" != 200 ] && ! grep -q 'already' <<<"$RESP"; then
  die "add mod failed (HTTP ${HTTP_CODE}): ${RESP}"
fi
log "${MOD_USER} is a mod of restricted"

cat > "${HERE}/.env.test" <<ENV
# Generated by seed.sh for the DISPOSABLE local Lemmy test stack. Gitignored. Not production.
COMMONS_TEST_BASE=${BASE}
COMMONS_TEST_ADMIN_USER=${ADMIN_USER}
COMMONS_TEST_ADMIN_PASSWORD=${ADMIN_PASS}
COMMONS_TEST_MEMBER_USER=${MEMBER_USER}
COMMONS_TEST_MEMBER_PASSWORD=${MEMBER_PASS}
COMMONS_TEST_MEMBER_PERSON_ID=${MEMBER_ID}
COMMONS_TEST_MOD_USER=${MOD_USER}
COMMONS_TEST_MOD_PASSWORD=${MOD_PASS}
COMMONS_TEST_MOD_PERSON_ID=${MOD_ID}
COMMONS_TEST_SANDBOX_COMMUNITY=sandbox
COMMONS_TEST_SANDBOX_COMMUNITY_ID=${SANDBOX_ID}
COMMONS_TEST_RESTRICTED_COMMUNITY=restricted
COMMONS_TEST_RESTRICTED_COMMUNITY_ID=${RESTRICTED_ID}
ENV
log "wrote ${HERE}/.env.test"
log "done"

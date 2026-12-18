#!/usr/bin/env bash
# Smoke checks for the patched forum UI (composer, privacy, federation) against the disposable local Lemmy
# test stack (see up.sh). Prints PASS/FAIL/SKIP per check; exits non-zero on any FAIL.
#
#   ./smoke.sh                       run against http://127.0.0.1:18536
#   FORUM_BASE_URL=... ./smoke.sh    another base URL (must be loopback)
#   READONLY=1 FORUM_BASE_URL=... ./smoke.sh
#                                    only checks that need no login and no writes
#
# Refuses to run against any non-loopback host unless READONLY=1. Credentials are
# read from .env.test (written by seed.sh) unless already set in the environment.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="${FORUM_BASE_URL:-http://127.0.0.1:18536}"
BASE="${BASE%/}"
READONLY="${READONLY:-0}"

host="$(printf '%s' "$BASE" | sed -E 's#^[a-zA-Z]+://([^/:]+).*#\1#')"
case "$host" in
  127.0.0.1|localhost) ;;
  *)
    if [ "$READONLY" != "1" ]; then
      echo "smoke: refusing to run against non-local host '${host}' (set READONLY=1 for GET-only checks)" >&2
      exit 2
    fi
    ;;
esac

API="${BASE}/api/v3"
ENV_FILE="${HERE}/.env.test"
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  set -a; . "$ENV_FILE"; set +a
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

FAILS=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1${2:+ :: $2}"; FAILS=$((FAILS + 1)); }
skip() { echo "SKIP  $1${2:+ :: $2}"; }

# get <url> [extra curl args...] -> body on stdout, HTTP code in $HTTP_CODE
get() {
  local url="$1"; shift
  HTTP_CODE="$(curl -sS -o "$WORK/body" -w '%{http_code}' "$@" "$url" 2>"$WORK/err" || echo 000)"
  cat "$WORK/body" 2>/dev/null
}

login() {
  # login <user> <pass> -> jwt on stdout (empty on failure)
  local user="$1" pass="$2" body
  body="$(jq -nc --arg u "$user" --arg p "$pass" '{username_or_email:$u,password:$p}')"
  get "${API}/user/login" -H 'Content-Type: application/json' -d "$body" >/dev/null
  if [ "$HTTP_CODE" = 200 ]; then
    jq -r '.jwt // empty' "$WORK/body" 2>/dev/null
  fi
}

# ---------------------------------------------------------------- credentials
if [ -z "${COMMONS_TEST_MEMBER_USER:-}" ] && [ "$READONLY" != "1" ]; then
  fail "credentials" "${ENV_FILE} missing; run up.sh (seed.sh writes it)"
  echo; echo "smoke: ${FAILS} FAIL"; exit 1
fi

MEMBER_JWT=""; MOD_JWT=""; ADMIN_JWT=""
SANDBOX_ID="${COMMONS_TEST_SANDBOX_COMMUNITY_ID:-}"

# --------------------------------------------------------- anonymous / GET-only
# Community page HTML, logged out: the composer must not render at all.
# Private instance: anonymous /c/sandbox redirects to /signup, so follow redirects.
get "${BASE}/c/sandbox" -L >"$WORK/anon.html"
if [ "$HTTP_CODE" = 200 ]; then
  if grep -q 'data-testid="pf-composer"' "$WORK/anon.html"; then
    fail "logged-out /c/sandbox has no composer" "data-testid=pf-composer present"
  else
    pass "logged-out /c/sandbox has no composer"
  fi
else
  fail "logged-out /c/sandbox reachable" "HTTP ${HTTP_CODE}"
fi

# Privacy: a private instance refuses anonymous API reads.
get "${API}/post/list" >"$WORK/anon-posts.json"
if [ "$HTTP_CODE" = 200 ] && grep -q '"posts"' "$WORK/anon-posts.json"; then
  fail "anonymous /api/v3/post/list is refused" "HTTP 200 with posts"
else
  pass "anonymous /api/v3/post/list is refused (HTTP ${HTTP_CODE})"
fi

# Federation: with federation_enabled=false the ActivityPub actor routes must not
# answer. Checks that the site's actor is not served as ActivityPub JSON.
get "${BASE}/" -H 'Accept: application/activity+json' >"$WORK/ap.json"
if [ "$HTTP_CODE" = 200 ] && grep -q '"@context"' "$WORK/ap.json"; then
  fail "ActivityPub actor is not served" "got JSON-LD with @context"
else
  pass "ActivityPub actor is not served (HTTP ${HTTP_CODE})"
fi

# Client bundle: find client.js from the /login HTML, then grep it.
get "${BASE}/login" >"$WORK/login.html"
CLIENT_SRC="$(grep -oE "src=[\"'][^\"']*js/client\.js[\"']" "$WORK/login.html" | head -1 | sed -E "s/^src=[\"']//; s/[\"']$//")"
if [ -z "$CLIENT_SRC" ]; then
  fail "client.js referenced from /login" "no js/client.js script tag"
else
  case "$CLIENT_SRC" in
    http*) CLIENT_URL="$CLIENT_SRC" ;;
    /*)    CLIENT_URL="${BASE}${CLIENT_SRC}" ;;
    *)     CLIENT_URL="${BASE}/${CLIENT_SRC}" ;;
  esac
  get "$CLIENT_URL" >"$WORK/client.js"
  if [ "$HTTP_CODE" = 200 ] && grep -q 'pf-composer' "$WORK/client.js"; then
    pass "client.js bundle contains pf-composer"
  else
    fail "client.js bundle contains pf-composer" "HTTP ${HTTP_CODE}, composer strings absent"
  fi

  # Lazy editor chunk. webpack builds chunk URLs at runtime, so the literal path never
  # appears in client.js: it holds a map {id:"pf-editor"} and a template
  # "js/"+map[id]+".client.js". Check the map entry, then fetch the derived URL.
  if ! grep -q '"pf-editor"' "$WORK/client.js"; then
    fail "client.js maps the pf-editor chunk" "no \"pf-editor\" chunk-name entry"
  else
    pass "client.js maps the pf-editor chunk"
    CHUNK_URL="$(dirname "$CLIENT_URL")/pf-editor.client.js"
    get "$CHUNK_URL" >"$WORK/pf-editor.js"
    if [ "$HTTP_CODE" = 200 ]; then
      pass "pf-editor chunk fetchable (pf-editor.client.js)"
    else
      fail "pf-editor chunk fetchable" "${CHUNK_URL} -> HTTP ${HTTP_CODE}"
    fi
    # Markers verified against the running build (2026-10-16). tiptap/ProseMirror are
    # minified and sit in shared vendor chunks, so the editor chunk itself carries the
    # exported factory name and its own class name instead.
    if [ "$HTTP_CODE" = 200 ] && grep -q 'createLtEditor' "$WORK/pf-editor.js" && grep -q 'pf-composer-prose' "$WORK/pf-editor.js"; then
      pass "pf-editor chunk holds the editor (createLtEditor)"
    else
      fail "pf-editor chunk holds the editor" "createLtEditor / pf-composer-prose absent from chunk"
    fi
  fi
  # The editor must be lazy: the editor library must not ship in the main bundle.
  # createLtEditor is allowed there: it is only the consumer's property access
  # (n.createLtEditor after import()), not the editor itself.
  LEAK="$(grep -o -E 'ProseMirror|tiptap' "$WORK/client.js" | sort -u | tr '\n' ' ')"
  if [ -z "$LEAK" ]; then
    pass "client.js does not contain the editor library (ProseMirror/tiptap)"
  else
    fail "client.js does not contain the editor library" "found: ${LEAK}"
  fi
fi

# ----------------------------------------------------------- authenticated checks
if [ "$READONLY" = "1" ]; then
  skip "login-dependent checks" "READONLY=1 runs GET-only checks, login is a POST"
  for name in "member /c/sandbox has composer" "member /c/sandbox SSR markup" \
              "member /c/restricted has no composer" "mod /c/restricted has composer" \
              "createPost markdown round-trip" "pictrs upload returns URL"; do
    skip "$name" "READONLY"
  done
else
  MEMBER_JWT="$(login "${COMMONS_TEST_MEMBER_USER:-}" "${COMMONS_TEST_MEMBER_PASSWORD:-}")"
  MOD_JWT="$(login "${COMMONS_TEST_MOD_USER:-}" "${COMMONS_TEST_MOD_PASSWORD:-}")"
  ADMIN_JWT="$(login "${COMMONS_TEST_ADMIN_USER:-}" "${COMMONS_TEST_ADMIN_PASSWORD:-}")"
  if [ -n "$MEMBER_JWT" ]; then pass "member login returns jwt"; else fail "member login returns jwt" "HTTP ${HTTP_CODE}"; fi
  if [ -n "$MOD_JWT" ];    then pass "mod login returns jwt";    else fail "mod login returns jwt"; fi
  if [ -n "$ADMIN_JWT" ];  then pass "admin login returns jwt";  else fail "admin login returns jwt"; fi

  # Member on sandbox (open community): composer rendered in the server HTML.
  if [ -n "$MEMBER_JWT" ]; then
    get "${BASE}/c/sandbox" -H "Cookie: jwt=${MEMBER_JWT}" >"$WORK/member-sandbox.html"
    if [ "$HTTP_CODE" = 200 ] && grep -q 'pf-composer' "$WORK/member-sandbox.html"; then
      pass "member /c/sandbox has composer"
    else
      fail "member /c/sandbox has composer" "HTTP ${HTTP_CODE}, pf-composer absent"
    fi
    if grep -q 'data-testid="pf-composer-collapsed"' "$WORK/member-sandbox.html"; then
      pass "member /c/sandbox SSR markup is the collapsed bar"
    else
      fail "member /c/sandbox SSR markup is the collapsed bar" "pf-composer-collapsed absent"
    fi

    get "${BASE}/c/restricted" -H "Cookie: jwt=${MEMBER_JWT}" >"$WORK/member-restricted.html"
    if [ "$HTTP_CODE" = 200 ] && ! grep -q 'data-testid="pf-composer"' "$WORK/member-restricted.html"; then
      pass "member /c/restricted has no composer"
    else
      fail "member /c/restricted has no composer" "HTTP ${HTTP_CODE}, composer present or page missing"
    fi
  else
    skip "member /c/sandbox has composer" "no member jwt"
    skip "member /c/sandbox SSR markup" "no member jwt"
    skip "member /c/restricted has no composer" "no member jwt"
  fi

  if [ -n "$MOD_JWT" ]; then
    get "${BASE}/c/restricted" -H "Cookie: jwt=${MOD_JWT}" >"$WORK/mod-restricted.html"
    if [ "$HTTP_CODE" = 200 ] && grep -q 'data-testid="pf-composer"' "$WORK/mod-restricted.html"; then
      pass "mod /c/restricted has composer"
    else
      fail "mod /c/restricted has composer" "HTTP ${HTTP_CODE}"
    fi
  else
    skip "mod /c/restricted has composer" "no mod jwt"
  fi

  # createPost with a markdown body must come back byte-for-byte.
  if [ -n "$MEMBER_JWT" ] && [ -n "$SANDBOX_ID" ]; then
    MD=$'**bold** *italic* ~~gone~~ `code`\n\n## Heading\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n```\nconst a = 1 < 2;\n```'
    NAME="E2E-smoke-$(date +%s)"
    body="$(jq -nc --arg n "$NAME" --argjson c "$SANDBOX_ID" --arg b "$MD" '{name:$n,community_id:$c,body:$b}')"
    get "${API}/post" -H 'Content-Type: application/json' -H "Authorization: Bearer ${MEMBER_JWT}" -d "$body" >/dev/null
    POST_ID="$(jq -r '.post_view.post.id // empty' "$WORK/body" 2>/dev/null)"
    if [ "$HTTP_CODE" != 200 ] || [ -z "$POST_ID" ]; then
      fail "createPost markdown round-trip" "create HTTP ${HTTP_CODE}: $(head -c 200 "$WORK/body")"
    else
      get "${API}/post?id=${POST_ID}" -H "Authorization: Bearer ${MEMBER_JWT}" >/dev/null
      GOT="$(jq -r '.post_view.post.body // empty' "$WORK/body" 2>/dev/null)"
      if [ "$GOT" = "$MD" ]; then
        pass "createPost markdown round-trip (post ${POST_ID})"
      else
        fail "createPost markdown round-trip (post ${POST_ID})" "body changed on read-back"
      fi
      # Clean up: author soft-delete.
      get "${API}/post/delete" -H 'Content-Type: application/json' -H "Authorization: Bearer ${MEMBER_JWT}" \
        -d "{\"post_id\":${POST_ID},\"deleted\":true}" >/dev/null
    fi
  else
    skip "createPost markdown round-trip" "needs member jwt and sandbox id"
  fi

  # pictrs upload of a 1x1 PNG.
  if [ -n "$MEMBER_JWT" ]; then
    base64 -d > "$WORK/tiny.png" <<'B64'
iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=
B64
    get "${BASE}/pictrs/image" -H "Authorization: Bearer ${MEMBER_JWT}" -F "images[]=@${WORK}/tiny.png;type=image/png" >/dev/null
    FILE="$(jq -r '.files[0].file // empty' "$WORK/body" 2>/dev/null)"
    if [[ "$HTTP_CODE" == 2* ]] && [ -n "$FILE" ]; then
      get "${BASE}/pictrs/image/${FILE}" -o /dev/null >/dev/null
      if [ "$HTTP_CODE" = 200 ]; then
        pass "pictrs upload returns a fetchable URL (${FILE})"
      else
        fail "pictrs upload returns a fetchable URL" "uploaded, but GET /pictrs/image/${FILE} -> HTTP ${HTTP_CODE}"
      fi
    else
      fail "pictrs upload returns URL" "HTTP ${HTTP_CODE}: $(head -c 200 "$WORK/body")"
    fi
  else
    skip "pictrs upload returns URL" "no member jwt"
  fi
fi

echo
if [ "$FAILS" -gt 0 ]; then
  echo "smoke: ${FAILS} FAIL"
  exit 1
fi
echo "smoke: all checks passed"

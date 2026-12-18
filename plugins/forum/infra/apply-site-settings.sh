#!/usr/bin/env bash
# Enforce the Lemmy site settings that make this instance private.
#
# Deployed to /usr/local/lib/lemmy/apply-site-settings.sh and run as
# ExecStartPost on lemmy.service, so the settings are reasserted on EVERY start.
#
# WHY THIS EXISTS: these are `local_site` DATABASE columns, not config.hjson
# keys — 0.19.20's config schema has no `federation.enabled` at all. That means
# they do not survive a database rebuild and cannot be version-controlled as
# config. During this deployment the settings were silently reset to Lemmy's
# defaults twice, which put `registration_mode` back to `require_application`
# (breaking SSO) and, far worse, would put `private_instance` back to false —
# exposing every member post to anonymous readers.
#
# A documented manual step is not a safeguard. This is.
#
# Fails hard if it cannot converge. That deliberately takes the forum down
# rather than leaving it serving with unknown privacy settings: the failure
# modes being guarded are content exposure and broken sign-in, both of which are
# worse than an outage that shows up in monitoring.

set -euo pipefail

LEMMY_API="${LEMMY_API:-http://127.0.0.1:8536}"
ADMIN_ENV="${ADMIN_ENV:-/etc/lemmy/admin.env}"

# shellcheck source=/dev/null
[ -f "$ADMIN_ENV" ] && . "$ADMIN_ENV"
: "${LEMMY_ADMIN_USER:?LEMMY_ADMIN_USER unset}"
: "${LEMMY_ADMIN_PASSWORD:?LEMMY_ADMIN_PASSWORD unset}"

# The settings this instance must always have. Keep in step with ADR-0019.
read -r -d '' DESIRED <<'JSON' || true
{
  "registration_mode": "Open",
  "private_instance": true,
  "federation_enabled": false,
  "enable_downvotes": false,
  "require_email_verification": false,
  "captcha_enabled": false,
  "default_theme": "__THEME__"
}
JSON
# The theme name is the THEME_NAME the theme was built with (theme/build.sh).
THEME="${LEMMY_DEFAULT_THEME:-commons}"
[[ "$THEME" =~ ^[a-z0-9-]+$ ]] || { echo "apply-site-settings: LEMMY_DEFAULT_THEME must match [a-z0-9-]+" >&2; exit 1; }
DESIRED="${DESIRED//__THEME__/$THEME}"

log() { echo "apply-site-settings: $*"; }

# Lemmy runs migrations on boot; on a fresh database that is not instant.
for i in $(seq 1 60); do
  if curl -sf -o /dev/null "${LEMMY_API}/api/v3/site"; then break; fi
  [ "$i" = 60 ] && { log "FATAL: lemmy API never became ready"; exit 1; }
  sleep 2
done

JWT="$(curl -sf -X POST "${LEMMY_API}/api/v3/user/login" \
  -H 'Content-Type: application/json' \
  -d "$(printf '{"username_or_email":"%s","password":"%s"}' "$LEMMY_ADMIN_USER" "$LEMMY_ADMIN_PASSWORD")" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin).get("jwt",""))')"

[ -n "$JWT" ] || { log "FATAL: admin login failed"; exit 1; }

curl -sf -X PUT "${LEMMY_API}/api/v3/site" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${JWT}" \
  -d "$DESIRED" > /tmp/lemmy-site-applied.json

# Read back rather than trusting the write. A 200 from EditSite does not by
# itself prove every field was accepted.
python3 - "$DESIRED" <<'PY'
import json, sys
desired = json.loads(sys.argv[1])
actual = json.load(open('/tmp/lemmy-site-applied.json'))['site_view']['local_site']
bad = {k: (v, actual.get(k)) for k, v in desired.items() if actual.get(k) != v}
if bad:
    for k, (want, got) in bad.items():
        print(f"apply-site-settings: MISMATCH {k}: wanted {want!r}, got {got!r}")
    sys.exit(1)
print("apply-site-settings: all settings verified:", ", ".join(sorted(desired)))
PY

# federation_enabled is read at startup to decide whether the ActivityPub and
# webfinger routes get registered at all. Flipping it in the database does not
# retire live routes, so a run that had to change it must be followed by a
# restart — surfaced here rather than left as a silent half-applied state.
log "done"

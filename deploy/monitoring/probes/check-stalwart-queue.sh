#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Stalwart outbound-queue probe.
#
# WHY THIS EXISTS
#
# A mail listener can stay up while the outbound queue behind it is stuck.
# Every existing target stays green and queued mail never leaves the host. This
# probe reads the Stalwart queue API and exports queue depth and recipient
# delivery state.
#
# WHAT IT EXPORTS
#
#   * commons_stalwart_probe_success      1 only when the queue API was read and parsed
#   * commons_stalwart_queue_messages     messages in the queue
#   * commons_stalwart_queue_oldest_message_age_seconds
#   * commons_stalwart_queue_recipients{status=scheduled|temp_failure|perm_failure|other}
#   * commons_stalwart_queue_max_retry_num
#   * commons_stalwart_queue_check_timestamp_seconds
#
# On failure only probe_success 0 and the check timestamp are written. The other
# metrics are deliberately omitted rather than written as zeros, because a zero
# queue depth would be a lie when the API could not be read.
#
# The admin secret is read from Stalwart's config.toml by python and written
# straight into a 0600 curl config file. It never passes through a shell
# variable, argv, or the journal.
#
# Usage:
#   check-stalwart-queue.sh                       # live: queue API on localhost:8443
#   check-stalwart-queue.sh --fixture FILE        # parse a saved API response
#   check-stalwart-queue.sh --out DIR             # write into DIR, not the collector
#   check-stalwart-queue.sh --now EPOCH           # fixed clock (tests only)
#
# Run by commons-stalwart-queue.timer (5 min), scraped via node_exporter's
# textfile collector. Alerts live in deploy/monitoring/alerts.yml; see
# docs/RUNBOOKS.md.
set -u
umask 077

if [[ -r /etc/commons/commons.env ]]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/commons/commons.env
  set +a
fi

: "${ORG_DOMAIN:=example.org}"
: "${COMMONS_ROOT:=/opt/commons}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"
TEXTFILE_DIR="${TEXTFILE_DIR%/}"

CONFIG=${STALWART_CONFIG:-/etc/stalwart-mail/config.toml}
API=${STALWART_QUEUE_API:-http://localhost:8443/api/queue/messages?limit=1000&values=1}
FIXTURE=""
NOW_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --fixture) FIXTURE="${2:?--fixture needs a path}"; shift 2 ;;
    --out)     TEXTFILE_DIR="${2:?--out needs a directory}"; shift 2 ;;
    --now)     NOW_OVERRIDE="${2:?--now needs an epoch}"; shift 2 ;;
    *) echo "check-stalwart-queue: unknown argument: $1" >&2; exit 2 ;;
  esac
done

OUT="$TEXTFILE_DIR/commons_stalwart_queue.prom"
WORK=$(mktemp -d) || exit 1
trap 'rm -rf "$WORK"' EXIT

NOW=${NOW_OVERRIDE:-$(date +%s)}
BODY="$WORK/body.json"

# Parser: stdlib only. Reads the API body (argv 1) and the clock (argv 2) and
# prints the full success exposition. Exits non-zero with a reason on stderr when
# the body is not a usable queue listing. The reason never contains the secret.
parse_queue() {
  python3 -I - "$1" "$2" <<'PY'
import datetime, json, re, sys

path, now = sys.argv[1], int(sys.argv[2])

def die(msg):
    print(f"parse: {msg}", file=sys.stderr)
    sys.exit(3)

try:
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
except Exception as e:
    die(f"body is not JSON ({type(e).__name__})")

data = doc.get("data") if isinstance(doc, dict) else None
if not isinstance(data, dict):
    die("no data object in response")
if data.get("status") is False:
    die("API reported status false")
items = data.get("items")
if not isinstance(items, list):
    die("data.items missing or not a list")

def to_epoch(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if re.fullmatch(r"\d+(\.\d+)?", s):
            return float(s)
        # Trim sub-microsecond digits (Stalwart may emit nanoseconds).
        s = re.sub(r"(\.\d{6})\d+", r"\1", s)
        if s.endswith(("Z", "z")):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.datetime.fromisoformat(s)
        except ValueError:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.timestamp()
    return None

def classify(st):
    if isinstance(st, dict):
        if not st:
            return "other"
        for wrapper in ("status", "state"):
            if wrapper in st:
                return classify(st[wrapper])
        name = str(next(iter(st)))
    elif isinstance(st, str):
        name = st
    else:
        return "other"
    n = name.lower()
    if "sched" in n:
        return "scheduled"
    if "temp" in n:
        return "temp_failure"
    if "perm" in n:
        return "perm_failure"
    return "other"

def as_int(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, str) and v.strip().isdigit():
        return int(v.strip())
    return None

# Total is authoritative when present, because the listing is capped by limit.
total = data.get("total")
messages = total if isinstance(total, int) and not isinstance(total, bool) else len(items)

ages = []
for it in items:
    created = to_epoch(it.get("created")) if isinstance(it, dict) else None
    if created is not None:
        ages.append(now - created)
if items and not ages:
    die("no queued message has a parseable created time")
oldest = max(0, round(max(ages))) if ages else 0

counts = {"scheduled": 0, "temp_failure": 0, "perm_failure": 0, "other": 0}
max_retry = 0
for it in items:
    if not isinstance(it, dict):
        continue
    for r in it.get("recipients") or []:
        if not isinstance(r, dict):
            counts["other"] += 1
            continue
        counts[classify(r.get("status"))] += 1
        rn = as_int(r.get("retry_num"))
        if rn is not None and rn > max_retry:
            max_retry = rn

out = []
out.append("# HELP commons_stalwart_probe_success 1 if the Stalwart queue API was read and parsed, 0 otherwise")
out.append("# TYPE commons_stalwart_probe_success gauge")
out.append("commons_stalwart_probe_success 1")
out.append("# HELP commons_stalwart_queue_messages Messages currently in the outbound queue")
out.append("# TYPE commons_stalwart_queue_messages gauge")
out.append(f"commons_stalwart_queue_messages {messages}")
out.append("# HELP commons_stalwart_queue_oldest_message_age_seconds Age of the oldest queued message (0 when empty)")
out.append("# TYPE commons_stalwart_queue_oldest_message_age_seconds gauge")
out.append(f"commons_stalwart_queue_oldest_message_age_seconds {oldest}")
out.append("# HELP commons_stalwart_queue_recipients Queued recipients by delivery status")
out.append("# TYPE commons_stalwart_queue_recipients gauge")
for s in ("scheduled", "temp_failure", "perm_failure", "other"):
    out.append(f'commons_stalwart_queue_recipients{{status="{s}"}} {counts[s]}')
out.append("# HELP commons_stalwart_queue_max_retry_num Highest retry_num across queued recipients")
out.append("# TYPE commons_stalwart_queue_max_retry_num gauge")
out.append(f"commons_stalwart_queue_max_retry_num {max_retry}")
out.append("# HELP commons_stalwart_queue_check_timestamp_seconds Unix time of the last successful queue read")
out.append("# TYPE commons_stalwart_queue_check_timestamp_seconds gauge")
out.append(f"commons_stalwart_queue_check_timestamp_seconds {now}")
print("\n".join(out))
PY
}

# Credentials: python reads the secret and writes the curl config itself, so the
# secret never enters a shell variable. Failure prints no detail.
write_curl_config() {
  python3 -I - "$CONFIG" "$1" <<'PY' 2>/dev/null
import os, sys, tomllib
cfg, dst = sys.argv[1], sys.argv[2]
try:
    with open(cfg, "rb") as f:
        secret = tomllib.load(f)["authentication"]["fallback-admin"]["secret"]
except Exception:
    sys.exit(1)
if not isinstance(secret, str) or not secret:
    sys.exit(1)
esc = secret.replace("\\", "\\\\").replace('"', '\\"')
fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    f.write(f'user = "admin:{esc}"\n')
PY
}

fail_reason=""
if [[ -n "$FIXTURE" ]]; then
  if ! cp -- "$FIXTURE" "$BODY" 2>/dev/null; then
    fail_reason="cannot read fixture $FIXTURE"
  fi
else
  CURL_CFG="$WORK/curl.cfg"
  if ! write_curl_config "$CURL_CFG"; then
    fail_reason="cannot read admin secret from $CONFIG"
  else
    code=$(curl -sS --max-time 20 -K "$CURL_CFG" -o "$BODY" -w '%{http_code}' "$API" 2>/dev/null)
    if [[ "$code" != "200" ]]; then
      fail_reason="queue API returned HTTP ${code:-none}"
    fi
  fi
fi

if [[ -z "$fail_reason" ]]; then
  if ! parse_queue "$BODY" "$NOW" > "$WORK/ok.prom" 2> "$WORK/parse.err"; then
    fail_reason="$(cat "$WORK/parse.err" 2>/dev/null)"
    fail_reason="${fail_reason:-parse failed}"
  fi
fi

if [[ -z "$fail_reason" ]]; then
  SRC="$WORK/ok.prom"
else
  echo "check-stalwart-queue: probe failed: $fail_reason" >&2
  SRC="$WORK/failed.prom"
  {
    echo '# HELP commons_stalwart_probe_success 1 if the Stalwart queue API was read and parsed, 0 otherwise'
    echo '# TYPE commons_stalwart_probe_success gauge'
    echo 'commons_stalwart_probe_success 0'
    echo '# HELP commons_stalwart_queue_check_timestamp_seconds Unix time of the last successful queue read'
    echo '# TYPE commons_stalwart_queue_check_timestamp_seconds gauge'
    echo "commons_stalwart_queue_check_timestamp_seconds $NOW"
  } > "$SRC"
fi

# Publish atomically: write beside the target, then rename over it.
tmp=$(mktemp "$TEXTFILE_DIR/.commons_stalwart_queue.XXXXXX") || exit 1
if cat "$SRC" > "$tmp" && chmod 644 "$tmp" && mv -f "$tmp" "$OUT"; then
  exit 0
fi
rm -f "$tmp"
echo "check-stalwart-queue: cannot write $OUT" >&2
exit 1

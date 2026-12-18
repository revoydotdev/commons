#!/usr/bin/env bash
# Build Talk (spreed) with the Commons project-room patch series and stage the bundles in
# ./dist/{js,css}. Does NOT deploy. Pinned to the version prod runs (Nextcloud 34 / Talk 24.0.3).
#
#   ./build.sh               full build into ./dist (needs git, node >= 20, npm)
#   ./build.sh --tree <dir>  clone the tag into <dir> (must not exist or be empty), apply the
#                            series and the overlay, then stop before npm. Use it to author the
#                            next patch against a tree with every earlier entry applied.
#
# The apply order is patches/series (one filename per line, # comments). A listed file that is
# missing, or a patches/*.patch that is not listed, fails the build.
set -euo pipefail
TAG="${SPREED_TAG:-v24.0.3}"
HERE="$(cd "$(dirname "$0")" && pwd)"

TREE=""
case "${1:-}" in
    "") ;;
    --tree)
        TREE="${2:-}"
        [ -n "$TREE" ] || { echo "usage: build.sh [--tree <dir>]" >&2; exit 2; }
        ;;
    *) echo "usage: build.sh [--tree <dir>]" >&2; exit 2 ;;
esac

# --- the series manifest -------------------------------------------------------------------
SERIES_FILE="$HERE/patches/series"
[ -f "$SERIES_FILE" ] || { echo "ERROR: $SERIES_FILE is missing" >&2; exit 1; }
SERIES=()
while IFS= read -r line; do
    line="${line%%#*}"
    line="$(printf '%s' "$line" | tr -d '[:space:]')"
    [ -n "$line" ] && SERIES+=("$line")
done < "$SERIES_FILE"
[ "${#SERIES[@]}" -gt 0 ] || { echo "ERROR: patches/series lists nothing" >&2; exit 1; }
for p in "${SERIES[@]}"; do
    [ -f "$HERE/patches/$p" ] || { echo "ERROR: patches/series lists $p but the file does not exist" >&2; exit 1; }
done
for f in "$HERE"/patches/*.patch; do
    name="$(basename "$f")"
    listed=0
    for p in "${SERIES[@]}"; do [ "$p" = "$name" ] && listed=1; done
    [ "$listed" = 1 ] || { echo "ERROR: patches/$name is not listed in patches/series (stray or removed patch)" >&2; exit 1; }
done

# --- clone, apply ---------------------------------------------------------------------------
if [ -n "$TREE" ]; then
    if [ -e "$TREE" ] && [ -n "$(ls -A "$TREE" 2>/dev/null)" ]; then
        echo "ERROR: $TREE exists and is not empty" >&2; exit 1
    fi
    mkdir -p "$TREE"
    WORK="$(cd "$TREE" && pwd)"
    SRC="$WORK"
else
    WORK="$(mktemp -d)"
    trap 'rm -rf "$WORK"' EXIT
    SRC="$WORK/spreed"
fi
git clone -q --depth 1 --branch "$TAG" https://github.com/nextcloud/spreed.git "$SRC"
cd "$SRC"
for p in "${SERIES[@]}"; do
    git apply --check "$HERE/patches/$p"
    git apply "$HERE/patches/$p"
    echo "applied $p"
done
# Whole files the patches rely on (shared link builders, the confirmation dialog, the PHP recurrence rule).
# They live as real files so nextcloud-apps/projecthub/tests can run them; a patch hunk could not be tested.
[ -d "$HERE/overlay" ] && cp -r "$HERE/overlay/." .

if [ -n "$TREE" ]; then
    echo "series + overlay applied to $SRC (tag $TAG, ${#SERIES[@]} patches); stopped before npm"
    exit 0
fi

npm ci --no-audit --no-fund
npm run build
rm -rf "$HERE/dist"; mkdir -p "$HERE/dist"
cp -r js css "$HERE/dist/"
# PHP the patches change (relative paths), shipped beside js/ and css/ by deploy.sh --spreed-patch-only.
{ git diff --name-only HEAD -- lib; git ls-files --others --exclude-standard -- lib; } > "$HERE/dist/php-files.txt"
while read -r f; do [ -n "$f" ] && install -D -m 644 "$f" "$HERE/dist/$f"; done < "$HERE/dist/php-files.txt"

# --- record of what was built (deploy.sh installs it on prod as commons-patch-series.json) ------
REPO_COMMIT="$(git -C "$HERE" rev-parse HEAD 2>/dev/null || echo unknown)"
if [ -n "$(git -C "$HERE" status --porcelain -- . 2>/dev/null)" ]; then REPO_DIRTY=true; else REPO_DIRTY=false; fi
SPREED_TAG_V="$TAG" HERE_V="$HERE" REPO_COMMIT_V="$REPO_COMMIT" REPO_DIRTY_V="$REPO_DIRTY" \
SERIES_V="$(printf '%s\n' "${SERIES[@]}")" node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const here = process.env.HERE_V;
const patches = process.env.SERIES_V.split("\n").filter(Boolean).map((name) => ({
  name, sha256: sha(fs.readFileSync(path.join(here, "patches", name))) }));
const overlay = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
  const p = path.join(d, e.name);
  if (e.isDirectory()) walk(p); else overlay.push({ path: path.relative(path.join(here, "overlay"), p), sha256: sha(fs.readFileSync(p)) });
} };
if (fs.existsSync(path.join(here, "overlay"))) walk(path.join(here, "overlay"));
const out = {
  spreed_tag: process.env.SPREED_TAG_V, patches, overlay,
  series_sha256: sha(patches.map((p) => p.sha256).join("") + overlay.map((o) => o.sha256).join("")),
  repo_commit: process.env.REPO_COMMIT_V, repo_dirty: process.env.REPO_DIRTY_V === "true",
  built_utc: new Date().toISOString(),
};
fs.writeFileSync(path.join(here, "dist", "series.json"), JSON.stringify(out, null, 2) + "\n");
'
echo "built Talk $TAG + ${#SERIES[@]} patches -> $HERE/dist ($(ls "$HERE/dist/js" | wc -l) js files, repo_dirty=$REPO_DIRTY)"

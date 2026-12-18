#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Compile the forum theme to CSS.
#
# The output is a build artifact and is deliberately NOT committed: it is a few
# hundred KB of generated Bootstrap and would swamp review of the ~40 lines of
# brand tokens that actually decide how the forum looks.
#
#   THEME_ACCENT='#1f5fbf' ./build.sh   -> ./dist/<THEME_NAME>.css
#   ./build.sh --install                -> also copies it to $LEMMY_THEME_DIR (default
#                                          /var/lib/lemmy/extra_themes) via $LEMMY_REMOTE_SHELL
#                                          (empty = this machine, using sudo)
#
# Brand values (all optional, neutral defaults):
#   THEME_NAME     file and theme name, [a-z0-9-]+          default: commons
#   THEME_ACCENT   links, buttons, focus                     default: #1f5fbf
#   THEME_TEXT     body text and headings                    default: #1a1a1a
#   THEME_BG       page background                           default: #ffffff
#   THEME_FONT     CSS font stack                            default: system UI stack
#   THEME_RADIUS   border radius                             default: 4px
#
# The lemmy-ui container mounts the theme directory at /extra_themes
# (LEMMY_UI_EXTRA_THEMES_FOLDER). Selecting the theme as the site default is a
# separate step, see README.md.
#
# Build-time network pulls (declared in plugins/forum/plugin.mjs sovereignty): npm
# registry (bootstrap, sass) and raw.githubusercontent.com (lemmy-ui's base variables).

set -euo pipefail

# lemmy-ui 0.19.20 builds its themes against these; keep both pinned in step
# with the deployed lemmy-ui image or the compiled output can drift from what
# the rest of the UI expects.
BOOTSTRAP_VERSION="5.3.3"
SASS_VERSION="1.77.8"
LEMMY_UI_TAG="0.19.20"

THEME_NAME="${THEME_NAME:-commons}"
THEME_ACCENT="${THEME_ACCENT:-#1f5fbf}"
THEME_TEXT="${THEME_TEXT:-#1a1a1a}"
THEME_BG="${THEME_BG:-#ffffff}"
THEME_FONT="${THEME_FONT:-system-ui, -apple-system, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif}"
THEME_RADIUS="${THEME_RADIUS:-4px}"

[[ "$THEME_NAME" =~ ^[a-z0-9-]+$ ]] || { echo "ERROR: THEME_NAME must match [a-z0-9-]+" >&2; exit 1; }
for c in "$THEME_ACCENT" "$THEME_TEXT" "$THEME_BG"; do
  [[ "$c" =~ ^#[0-9a-fA-F]{6}$ ]] || { echo "ERROR: colours must be #rrggbb, got: $c" >&2; exit 1; }
done
[[ "$THEME_RADIUS" =~ ^[0-9]+(px|rem)$ ]] || { echo "ERROR: THEME_RADIUS must look like 4px" >&2; exit 1; }
[[ "$THEME_FONT" =~ ^[A-Za-z0-9\ ,\"\'.-]+$ ]] || { echo "ERROR: THEME_FONT has characters outside [A-Za-z0-9 ,\"'.-]" >&2; exit 1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD="${HERE}/.build"
DIST="${HERE}/dist"

mkdir -p "$BUILD" "$DIST"
cd "$BUILD"

# lemmy-ui's shared base variables, which every stock theme imports. Fetched
# rather than vendored so it cannot silently drift from the deployed image.
curl -fsSL "https://raw.githubusercontent.com/LemmyNet/lemmy-ui/${LEMMY_UI_TAG}/src/assets/css/themes/_variables.scss" \
  -o _variables.scss

cp "${HERE}/_variables.theme.scss" "${HERE}/_navbar.theme.scss" "${HERE}/_composer.theme.scss" .
cat > _brand.scss <<SCSS
\$brand-accent: ${THEME_ACCENT};
\$brand-text: ${THEME_TEXT};
\$brand-bg: ${THEME_BG};
\$brand-font: ${THEME_FONT};
\$brand-radius: ${THEME_RADIUS};
SCSS
printf '@import "variables.theme";\n@import "bootstrap/scss/bootstrap";\n@import "navbar.theme";\n@import "composer.theme";\n' > theme.scss

# An isolated manifest is required, not cosmetic: without it npm walks up to the
# repo's own package.json and tries to install these into the project itself.
[ -f package.json ] || printf '{ "name": "commons-lemmy-theme", "private": true }\n' > package.json

if [ ! -d node_modules/bootstrap ]; then
  npm install --silent --no-audit --no-fund --no-package-lock \
    "bootstrap@${BOOTSTRAP_VERSION}" "sass@${SASS_VERSION}"
fi

OUT="${DIST}/${THEME_NAME}.css"
./node_modules/.bin/sass --load-path=node_modules --no-source-map --quiet theme.scss "$OUT"

echo "built ${OUT} ($(du -h "$OUT" | cut -f1))"

# Fail loudly if the brand tokens did not survive the compile. A theme that
# builds cleanly but drops the palette still looks wrong, and only in a browser.
lc() { printf '%s' "$1" | tr 'A-F' 'a-f'; }
for token in "--bs-primary: $(lc "$THEME_ACCENT")" "--bs-body-bg: $(lc "$THEME_BG")"; do
  # `--` is required: these tokens begin with "--", which grep would otherwise
  # parse as options.
  grep -qiF -- "$token" "$OUT" || {
    echo "ERROR: expected token missing from output: ${token}" >&2
    exit 1
  }
done
echo "brand tokens verified"

if [ "${1:-}" = "--install" ]; then
  DEST="${LEMMY_THEME_DIR:-/var/lib/lemmy/extra_themes}"
  RUN="${LEMMY_REMOTE_SHELL:-}"
  $RUN sudo install -d -o root -g root -m 755 "$DEST"
  $RUN sudo tee "${DEST}/${THEME_NAME}.css" < "$OUT" > /dev/null
  $RUN sudo systemctl restart commons-lemmy.service
  echo "installed ${DEST}/${THEME_NAME}.css and restarted the stack"
fi

# Forum theme

A Lemmy theme (Bootstrap 5, built on lemmy-ui's shared base variables) for the
patched forum UI. Brand values are build-time environment variables, so a
deployment changes configuration, not source.

## What's here

| File | Role |
|---|---|
| `_variables.theme.scss` | Maps the brand tokens onto Bootstrap variables. |
| `_navbar.theme.scss` | Header and menu row styling for `ui/navbar.patch`. |
| `_composer.theme.scss` | Inline "Create a post" composer (`ui/community-composer.patch`). Uses only the tokens. |
| `build.sh` | Generates `_brand.scss` from `THEME_*`, compiles to `dist/<THEME_NAME>.css`. `--install` copies it to the host. |
| `dist/`, `.build/` | Generated, git-ignored. |

The compiled CSS is a few hundred KB of Bootstrap and is deliberately not
committed.

## Brand tokens

| Variable | Default | Used for |
|---|---|---|
| `THEME_NAME` | `commons` | theme name and file name (`[a-z0-9-]+`) |
| `THEME_ACCENT` | `#1f5fbf` | links, buttons, focus rings |
| `THEME_TEXT` | `#1a1a1a` | body text and headings |
| `THEME_BG` | `#ffffff` | page background |
| `THEME_FONT` | system UI stack | font family; restated, not webfont-loaded |
| `THEME_RADIUS` | `4px` | border radius |

Colours must be `#rrggbb`. Values are validated before they reach the Sass
source.

Two decisions that look like mistakes but are not:

- `$danger` is fixed (`#d8486a`), not derived from the accent. The stock theme
  defines `$danger: darken($primary, 25%)`, which renders delete, ban and remove
  controls as a dark shade of the accent and makes them look like ordinary
  buttons.
- `$enable-dark-mode: false`. Left on, Bootstrap 5.3 emits a full
  `[data-bs-theme=dark]` palette lemmy-ui can switch to. Remove the line in
  `_variables.theme.scss` if your deployment has a dark mode the forum should
  match.

## Build

```bash
THEME_ACCENT='#7a2bd1' THEME_NAME=myorg ./build.sh   # -> dist/myorg.css
LEMMY_REMOTE_SHELL='ssh admin@forum-host' ./build.sh --install
```

`build.sh` pins Bootstrap 5.3.3 and sass 1.77.8 and fetches lemmy-ui's shared
`_variables.scss` at tag 0.19.20 from raw.githubusercontent.com. Keep these in
step with the lemmy-ui tag in `../ui/build.sh`. It fails if the accent and
background do not appear in the compiled CSS.

## Deploy

1. `./build.sh --install` writes `${LEMMY_THEME_DIR:-/var/lib/lemmy/extra_themes}/<THEME_NAME>.css`
   (mounted into the container at `/extra_themes`) and restarts the stack.
2. Select it as the site default. This is a separate step; installing the file
   changes nothing users see. `../infra/apply-site-settings.sh` reasserts
   `default_theme` on every start when `LEMMY_DEFAULT_THEME` is set in
   `/etc/lemmy/admin.env`, or do it once by hand:

```bash
curl -X PUT https://forum.example.org/api/v3/site \
  -H 'Content-Type: application/json' -H "Authorization: Bearer $ADMIN_JWT" \
  -d '{"default_theme":"myorg"}'
```

Verify with `curl -s https://forum.example.org/css/themes/myorg.css | grep -o -- '--bs-primary: [^;]*'`.

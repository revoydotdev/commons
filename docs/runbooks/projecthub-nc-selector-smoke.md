# Runbook: ProjectHub Nextcloud selector smoke test

**Not an alert.** A manual check that the Nextcloud-owned DOM that ProjectHub's CSS and JS hook into still
exists. ProjectHub targets about 60 Nextcloud selectors (header, unified search, Collectives/Text editor, Talk
sidebar, Files icons, Deck titles, `OC` globals). Its unit tests build fixtures from our own assumptions, so they
keep passing when Nextcloud changes its markup. This script drives a real, logged-in Nextcloud instead.

**Script:** `scripts/projecthub/nc-selector-smoke.mjs`. Read-only (GET navigations, opening the search field and
typing a query; the only form submitted is the login). The pages it opens still make their own background
writes, as for any visitor: Talk joins the room session and moves the read marker, ProjectHub may record a visit.
Not wired to CI: it needs a live Nextcloud and a real account.

## When to run

- Before a Nextcloud major upgrade, as a baseline (see the pin advisory in the repository docs), and right after it.
- After any Nextcloud minor upgrade.
- After a ProjectHub deploy that touches `css/bar.css`, `css/talk.css`, `css/global.css`, `css/tokens.css`,
  `src/bar/`, `src/search/` or `js/projecthub-*.js`.

## One-time setup

```bash
mkdir -p ~/.cache/ph-smoke && cd ~/.cache/ph-smoke && npm i playwright-core
```

Chromium comes from the configured Chromium binary when it is on PATH (or `PH_SMOKE_CHROME`), otherwise
Playwright's bundled one (`npx playwright-core install chromium`). Run it headless on a dedicated workspace.

## Test account

Use the lldap test user `<test-user>`: a test member of the target collectives with the role and tier badges. Its
password is in `~/.config/commons/<test-user>-password`; pass the path, never the value, and do not print it.
Use `PH_SMOKE_PROJECT_ID=<project-id>`.

## Run

```bash
cd /path/to/commons
PLAYWRIGHT_DIR=~/.cache/ph-smoke \
PH_SMOKE_USER=<test-user> \
PH_SMOKE_PASS_FILE=~/.config/commons/<test-user>-password \
PH_SMOKE_PROJECT_ID=<project-id> \
node scripts/projecthub/nc-selector-smoke.mjs --json /tmp/ph-smoke.json
```

- `--list` prints the check table without a browser.
- Defaults to production (`PH_SMOKE_BASE=https://${ORG_DOMAIN}/cloud`). Login goes through
  `/login?direct=1`, the local Nextcloud form, because plain `/login` redirects to the portal (user_oidc).
  `PH_SMOKE_STORAGE_STATE=<file>` reuses a saved session instead.
- The Talk room and the Collectives landing are discovered from the project home page's tab links. The rest need
  a target, otherwise their checks print `SKIP <var>`: `PH_SMOKE_COLLECTIVE_PATH` (a wiki page path, e.g.
  `/apps/collectives/<Slug>-58/<Page>`), `PH_SMOKE_DOCS_FILES_PATH` (the Docs-Files page), `PH_SMOKE_FILES_DIR`,
  `PH_SMOKE_DECK_BOARD`, `PH_SMOKE_TALK_TOKEN`, `PH_SMOKE_COLLECTIVE_LANDING`. A SKIP is not a PASS; supply every
  target before an upgrade sign-off.
- `PH_SMOKE_TIMEOUT_MS` (default 15000) per check; `PH_SMOKE_OUT` is where FAIL screenshots go (default `$TMPDIR`
  or `/tmp`, file `ph-smoke-<id>.png`).

Exit codes: 0 no FAIL, 1 at least one FAIL, 2 setup problem (missing env, Playwright missing, login rejected).

## Reading a result

```
FAIL 5b #app-sidebar-vue .app-sidebar-tabs__nav — Talk room (depends: css/talk.css:69-82) [waiting for selector ...]
```

The `depends:` path is relative to `nextcloud-apps/projecthub/` and names the ProjectHub code that stops working.
Open the page in a browser, find what Nextcloud renamed the element to, and fix the selector in that file (and
the matching list in the `css/tokens.css` header comment). A fix to CSS or JS needs a ProjectHub version bump.

Notes:

- Negative controls (`10a`-`10c`, `1b`, `5d`) pass when the element is absent or hidden, so they prove our hide
  rules have not made something visible, not that the Nextcloud element still exists.
- `4` (landing redirect) must run before any `?ph=wiki` visit, which sets the escape-hatch cookie; the script
  orders it first. If it fails, check the nginx 302 in `docs/infra/nginx/${ORG_DOMAIN}.conf` as well
  as `src/collectives-redirect.js`.
- Not covered: the dark-theme logo filter (needs a dark-theme account) and the CSS-module hash selector at
  `css/talk.css:82`, which only shows up as a visual regression.

# Forum plugin (Lemmy)

A members-only forum: Lemmy 0.19.x behind the SSO bridge and an nginx
`auth_request` perimeter, with a patched lemmy-ui, a themed stylesheet, a
`forum/v1` interface and a Lemmy adapter.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

| Path | What |
|---|---|
| `plugin.mjs` | v2 manifest (`provides: forum/v1`, upstream-adapter), health, reconcile of the database-held privacy settings, runbooks. |
| `interface.mjs`, `conformance.mjs` | The `forum/v1` contract and its provider-agnostic test suite. |
| `forum-adapter.mjs`, `fake-lemmy.mjs` | The Lemmy adapter and a strict fake Lemmy HTTP server used to test it. |
| `graphql.mjs` | Schema module for the unified gateway. |
| `infra/` | Compose, Lemmy config, systemd units, site-settings enforcement, admin-moderator sync. See `infra/README.md`. |
| `sso-bridge/` | The single-sign-on bridge. |
| `ui/` | lemmy-ui patch series, `forum-terms.py`, `build.sh`, example wording config. |
| `theme/` | Bootstrap-based theme; brand values are build-time variables. |
| `test/` | A disposable local Lemmy stack with synthetic users and communities, and a curl smoke test. |

Design note on whether to keep Lemmy: [`docs/BESPOKE-FORUM.md`](../../docs/BESPOKE-FORUM.md).

## Install

1. Render `infra/` templates and install the units (`infra/README.md`). Set
   `LEMMY_VERSION`, `FORUM_HOST`, and the admin variables.
2. Build the UI and theme (below), load the image on the host, and set
   `LEMMY_UI_IMAGE` to the tag `ui/build.sh` prints.
3. Start `commons-lemmy.service`. `apply-site-settings.sh` runs as
   `ExecStartPost` and fails the unit unless the forum is private.
4. Put the nginx perimeter in front (`deploy/bare-metal/nginx/forum.conf.tmpl`)
   and start the SSO bridge.

## Build the patched UI

```bash
cd plugins/forum/ui
cp forum-ui.example.json forum-ui.json   # edit; supportEmail is required
./build.sh --check                       # clone, apply patches, resolve wording; no image
./build.sh                               # builds commons-lemmy-ui:0.19.20-pf1
LEMMY_REMOTE_SHELL='ssh admin@forum-host' ./build.sh --install
```

`forum-ui.json` holds the forum noun (default Forum/Forums), site title,
intro line, notice, support contact and the URL members use to propose a new
area. It is the only place deployment wording lives; the patches contain none.
Two placeholders in the patched `navbar.tsx` (`__FORUM_PROPOSE_URL__`,
`__FORUM_SUPPORT_EMAIL__`) are filled by `forum-terms.py` after validation.

**Pinned upstream: lemmy-ui `0.19.20`** (git tag, cloned with submodules).
All nine patches were checked to apply to that tag with `git apply --check`.
The Lemmy server image is `dessalines/lemmy:${LEMMY_VERSION}`; keep it on the
same version.

| Patch | Effect |
|---|---|
| `navbar.patch` | Plain-heading title, intro, notice and a joined button row; removes the create-community entry. |
| `home.patch` | Removes the site box; the subscribed list moves up. |
| `sidebar.patch` | Accent-coloured "Create a post" button. |
| `post-form.patch`, `create-post-community.patch` | Posts are made from inside an area; no community picker, no NSFW box. |
| `community-composer.patch` | Inline composer on each area page (tiptap, emits markdown), with drafts in `localStorage`. Adds exact-pinned tiptap packages and a regenerated `pnpm-lock.yaml`. |
| `post-sort.patch`, `sort-options.patch` | Comment sort reduced to Top/Oldest/Newest; post sort to Oldest/Newest/Most active. |
| `sort-help.patch` | Removes the help links beside the sort selects (they pointed at upstream's documentation site). |

String overrides go through `en.json` keys (`forum-terms.py`), never literals
in TSX, so lemmy-ui's typed i18n keys keep working. Only English is edited;
other locales fall back to English for the added keys.

## Build the theme

```bash
cd plugins/forum/theme
THEME_NAME=myorg THEME_ACCENT='#7a2bd1' ./build.sh
```

See `theme/README.md` for every variable. Set `LEMMY_DEFAULT_THEME` in
`/etc/lemmy/admin.env` so the settings enforcement selects it.

## Test

```bash
node --test plugins/test/forum-lemmy.test.mjs plugins/test/forum-graphql.test.mjs   # no Docker
plugins/forum/test/up.sh && plugins/forum/test/smoke.sh                             # disposable stack
plugins/forum/test/down.sh
```

The Node tests run the conformance suite against the adapter and a fake Lemmy.
The Docker stack is for the UI patches: `up.sh` builds the theme and UI image if
missing, starts Postgres, Lemmy, pict-rs, lemmy-ui and a local proxy bound to
`127.0.0.1:18536`, and seeds synthetic users and two synthetic communities.
`smoke.sh` refuses non-loopback hosts unless `READONLY=1`. The smoke test's
anonymous-API and ActivityPub checks have not been run against a live stack
yet.

## Sovereignty

Declared in `plugin.mjs` and true as of this change:

- **Federation is off.** `federation_enabled` is a database column, enforced
  false by `infra/apply-site-settings.sh` on every start and checked by
  `reconcile()`. The compose file has no proxy that routes ActivityPub
  traffic. It is declared as an optional external service, off by default.
- **No email, no captcha service.** The Lemmy config has no `email` block and
  captcha is disabled, so no SMTP or captcha provider is contacted.
- **Images are local.** Uploads go to pict-rs on loopback; the volume is
  `/var/lib/lemmy/pictrs`.
- **Link metadata.** Lemmy fetches pages that members link to, from the server.
  There is no known switch in 0.19.x. Declared as an external service; block
  outbound HTTP from the container to stop it, and confirm with an egress
  capture. <!-- FILL: egress capture result -->
- **Embedded third-party media** is fetched by readers' browsers. Limit it with
  a Content-Security-Policy `img-src` at nginx.
- **Build-time pulls:** Docker Hub, GitHub, raw.githubusercontent.com and the
  npm registry. Nothing is contacted at run time for these.
- **Exit:** `pg_dump` of the Lemmy database and a copy of the pict-rs volume;
  or `forum.exportAll()` for a JSON copy of communities, posts and comments.
  Runbook: `docs/runbooks/forum-export.md`.

## Upgrade path

1. Read the Lemmy and lemmy-ui release notes for the target version.
2. Bump the version in `ui/build.sh`, `theme/build.sh`, `test/docker-compose.yml`,
   `LEMMY_VERSION` and the plugin's `versionPins` together.
3. `ui/build.sh --check`. A failing hunk names the patch; see
   `docs/runbooks/forum-ui-patch-rebase.md`.
4. Build, bring up `test/`, run `smoke.sh`, then deploy and confirm
   `forum-anonymous-gate-broken` stays quiet.
5. Take a database dump before the Lemmy server image changes: Lemmy
   migrates the schema on boot and an older server image may refuse to start
   on a newer schema.

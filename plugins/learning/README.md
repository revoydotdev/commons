# learning-moodle

Provides `learning/v1` (courses, guest preview, enrolment, completion, export) from a
self-hosted Moodle 5.3 LTS. Kind: `upstream-adapter`. The plugin has two parts:

- `plugin.mjs`, `moodle-adapter.mjs`: the Commons adapter. It talks to Moodle's REST web
  service on the loopback port and implements the interface in `interface.mjs`.
- `infra/`: the Docker stack (Moodle, PostgreSQL, a cron container), the `theme_commons`
  Boost child theme, install scripts and a synthetic demo course.

`conformance.mjs` is the definition of `learning/v1`. A native provider would pass the same
suite (see `docs/BESPOKE-LEARNING.md`). `graphql.mjs` is the schema module for the gateway.

## Install

```sh
cd plugins/learning/infra
COMMONS_LEARN_URL=https://example.org/learn \
COMMONS_LDAP_URL=ldap://host.docker.internal:3890 \
COMMONS_LDAP_BASE_DN=ou=people,dc=example,dc=org \
COMMONS_LDAP_BIND_DN=uid=moodle-bind,ou=people,dc=example,dc=org \
COMMONS_LDAP_BIND_PASSWORD=... \
  ./scripts/setup-env.sh      # writes .env (0600) with a generated DB password
./scripts/up.sh               # builds the image (pulls from GitHub, see below) and starts it
./scripts/install.sh          # first run: install DB; every run: upgrade + apply configuration
./scripts/seed.sh             # optional: synthetic demo course
```

`install.sh` writes `.admin-password` (the Moodle admin login) and `.ws-token` (the web-service
token) next to `.env`, mode 0600, gitignored, never printed. Back them up with `.env`.

Then:

1. Proxy the public URL to the loopback port. `deploy/bare-metal/nginx/portal.conf.tmpl` has a
   `/learn` block that matches `COMMONS_LEARN_URL=https://<domain>/learn` and port 8094.
2. Enable the plugin in the org config: `enabledPlugins: ['learning-moodle']` and set
   `COMMONS_LEARN_BASE_URL=http://127.0.0.1:8094` and `COMMONS_LEARN_WS_TOKEN=<contents of .ws-token>`
   (or pass `baseUrl` / `token` in the plugin config).
3. Optional: `capabilityProviders: { 'learning/v1': 'learning-moodle' }` to make it required.
4. Optional: `deploy/backups/backup-moodle.sh` and its timer (database plus `moodledata`).

## Configuration

Everything is `COMMONS_*` environment in `infra/.env` (see `infra/.env.example`).

| Variable | Meaning |
| --- | --- |
| `COMMONS_LEARN_URL` | Public URL, including path prefix. Becomes Moodle's `wwwroot`. |
| `COMMONS_LEARN_PORT` | Loopback port of the web container (default 8094). The compose file publishes on `127.0.0.1` only; the database has no host port. |
| `COMMONS_LEARN_SITE_NAME`, `_SHORTNAME`, `_ADMIN_USER`, `_ADMIN_EMAIL` | Used once, at first install. |
| `COMMONS_LEARN_BRAND_COLOUR` | `#rrggbb` brand colour (links, buttons, focus rings). |
| `COMMONS_LEARN_WELCOME_TITLE`, `_SUBTITLE`, `_BODY` | Front page text; empty uses the theme defaults. |
| `COMMONS_LEARN_PUBLIC_PREVIEW` | `1` auto-signs guests in so a course's public preview opens without a login screen. Default `0`. Each course still opts in to guest access. |
| `COMMONS_LDAP_*` | Identity, below. |
| `COMMONS_LEARN_SMTP_*`, `COMMONS_LEARN_NOREPLY_ADDRESS` | Optional outbound mail. Empty means Moodle sends no email. |

The logo is Moodle's own "compact logo" (Site administration, Appearance, Logos); the theme
shows it beside the site name when set. Colour and text are also editable under the theme's
settings page. No logo or mark ships with this plugin.

## Identity

Members sign in to Moodle with their existing directory account, through Moodle's built-in LDAP
authentication against lldap. Moodle stores no password for them; it checks the one in the
directory at each sign-in, and creates the Moodle account on first sign-in. Restrict who may
sign in with `COMMONS_LDAP_USER_FILTER` (for example a `memberOf` clause for one group).

Why LDAP and not OIDC against the SSO provider: Moodle core has no OIDC client, so OIDC would add
a third-party plugin to pin and keep compatible. LDAP is in core and uses the same directory the
SSO provider already uses. The cost is that members type their password into Moodle's own login
form, so Moodle sees it in transit, and there is no shared session: signing in to the portal does
not sign you in to Moodle. If a shared session matters more than the extra plugin, switch to OIDC;
only `cli/configure.php` and the manifest change, the `learning/v1` code does not.

Requirements and cautions:

- lldap must be reachable from the container. `host.docker.internal` resolves to the Docker host;
  if lldap is bound to `127.0.0.1` the container cannot reach it. Bind it to the bridge gateway
  address or a LAN address and firewall it, or put both on one Docker network.
- Use `ldaps://` or `COMMONS_LDAP_START_TLS=1` unless the link is a local, trusted network. The
  bind password is sent over this link.
- Moodle needs a first and last name. The attribute mapping is `givenName` and `sn`. If your
  directory leaves them empty, check how the first sign-in behaves and adjust the mapping.
- A learner who has never signed in has no Moodle account, so `enrol` refuses them (`not_found`).
  The adapter never creates accounts.

## Sovereignty notes

Declared in `plugin.mjs` (`SOVEREIGNTY`) and pinned by tests. Runs on the deployment host; data in
the compose volumes `moodle-db`, `moodle-data`, `moodle-config`.

Build time (not while serving): GitHub for the Moodle tag and three third-party plugins (StudentQuiz,
Custom Certificate, Moove), each checked against a full commit hash so a moved tag fails the build;
Docker Hub and Debian mirrors for base images and packages.

Runtime calls Moodle can make, and what this plugin does about each (our reading of Moodle's
behaviour, not a packet capture):

| Call | State after install | How |
| --- | --- | --- |
| Update check against Moodle's servers | off | `disableupdatenotifications`, `disableupdateautodeploy` in the generated `config.php`, and the update-check scheduled task disabled |
| H5P content-type hub download | off | scheduled task disabled; upload `.h5p` packages instead |
| One-click plugin install from the plugins directory | off | `disableonclickaddoninstall` |
| Site registration with Moodle HQ | never done | an admin could do it by hand |
| MathJax from a CDN (members' browsers) | off | text filter disabled |
| Outbound email | off | no SMTP host unless `COMMONS_LEARN_SMTP_HOSTS` is set |

Verify, do not trust: after install, run the stack for a day with container egress logged or
blocked (for example a firewall rule on the compose bridge) and see what is attempted. Report
anything not in this table. `docker compose exec -u www-data web php admin/cli/scheduled_task.php --list`
shows the task state. Moodle's help links point at its documentation site; they are followed only
when someone clicks them.

Exit path: `infra/scripts/export-course.sh <id>` writes a `.mbz` course backup that restores into any
Moodle; `pg_dump` of the database plus the `moodledata` volume is a complete copy
(`deploy/backups/backup-moodle.sh`). Whether your Moodle release also exports to other course
formats is release-dependent; check before relying on it.

## What is and is not tested

Tested (`node --test plugins/learning/learning.test.mjs`): the adapter and the `learning/v1`
conformance suite against `fake-moodle.mjs`, a small HTTP server that mimics the web-service calls
the adapter makes; manifest validity; health outcomes; error redaction; the GraphQL module; that the
declared hardening flags and commit pins are present in the infra files.

Not tested: a real Moodle. The web-service function names and response shapes come from Moodle's
documentation; `cli/configure.php` (service account, role capabilities, token, scheduled-task
names), the LDAP settings and the seed use Moodle APIs that were not run by the authors of this
extraction. The first live install is the real test. Watch the output of `install.sh`, then call
`listCourses` and `completionState` for a seeded learner. If a call answers `accessexception`, add the
capability it names to the list in `cli/configure.php`.

## Upgrade notes

- Moodle and every plugin are pinned by tag and commit in `infra/Dockerfile`. To move: read the
  release notes, change the `*_REF` and `*_SHA` args together, back up (`backup-moodle.sh`), rebuild
  with `./scripts/up.sh`, then `./scripts/install.sh` (runs the upgrade and re-applies configuration).
  Do not move the Moodle pin without checking each third-party plugin's compatibility first; a plugin
  that does not declare support for the new Moodle blocks the upgrade.
- `versionPins` in the manifest (5.3.x) makes `health()` report `degraded` when the site runs a
  release outside the tested range. Move it with the Dockerfile.
- The forked theme templates (`layout/drawers.php`, `templates/frontpage.mustache`,
  `templates/theme_boost/navbar.mustache`, `templates/theme_boost/footer.mustache`) copy Boost
  v5.3.0. Re-diff each against Boost whenever the Moodle pin moves. They are forks on purpose:
  chrome changes are made in the templates, never by hiding elements with CSS.
- Moodle upgrades are one-way; the database does not downgrade. Restore from the backup instead.
- Moodle cron runs once a minute in the `cron` container; a stopped cron container stops
  notifications, completion cron tasks and cleanup.

## Licences and asset provenance

| Item | Source | Licence | Notes |
| --- | --- | --- | --- |
| `infra/theme/commons/**` (PHP, mustache, SCSS) | Original Commons work; the forked layout and templates derive from Moodle's Boost theme (v5.3.0) | GPL-3.0-or-later | A Moodle plugin that incorporates Moodle code must be GPL-compatible; GPL-3.0 and AGPL-3.0 combine. Files carry SPDX or Moodle's own header. |
| `infra/theme/commons/fonts/Nunito.woff2` | Nunito, The Nunito Project Authors (<https://github.com/googlefonts/nunito>), public Google Fonts distribution | OFL-1.1 | `OFL.txt` shipped alongside, unmodified. Do not sell the font by itself. sha256 `ba344451eab25b217a165363b1982048a5e5830a0daf36577973955a04cac793`. |
| Moodle 5.3.0 | <https://github.com/moodle/moodle>, commit `42622298fe06f9626d988d60b2bf589bd8f850e8` | GPL-3.0-or-later | Fetched at build time, not vendored. |
| StudentQuiz 5.5.0 | <https://github.com/studentquiz/moodle-mod_studentquiz>, commit `00fee57d3c5f71ac55d089efb89359a62c72d567` | GPL-3.0-or-later | Fetched at build time. |
| Custom Certificate 5.3.4 | <https://github.com/mdjnelson/moodle-mod_customcert>, commit `e5542659ad9c78e2b3e6d38f5e443aeb8781f8d9` | GPL-3.0-or-later | Fetched at build time. |
| Moove theme | <https://github.com/willianmano/moodle-theme_moove>, commit `b2c44a8eb64532dbe3fa0f0d574fffcbc88e4293` | GPL-3.0-or-later | Fetched at build time; installed but not selected by the Commons theme settings. Licence per its repository; check before redistributing an image. |
| Demo course (`infra/seed/`) | Invented for this repository | AGPL-3.0-or-later | No media. |

No logo, favicon or other organisation mark is included. Add yours through Moodle's Logos setting.

`infra/` code outside the theme and seed is AGPL-3.0-or-later like the rest of Commons. Built Docker
images contain GPL Moodle code: if you distribute an image, you distribute the corresponding source
(the pinned commits above are it).

## Operations

```sh
./scripts/up.sh                 # rebuild and start/update
./scripts/install.sh            # idempotent install, upgrade and configuration
./scripts/export-course.sh 2    # course 2 as .mbz into ./exports
./scripts/down.sh               # stop, keep volumes
docker compose logs -f web
```

Never run `docker compose down --volumes` except to delete all Moodle data after a verified backup.

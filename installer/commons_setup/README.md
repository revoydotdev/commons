# commons_setup

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

The installer core: it turns a choice of services into a plan, then applies the plan to an Arch host. Python 3 standard library only.

```
installer/commons-setup --select nocodb,mail --domain example.org --admin-email you@example.org --dry-run
installer/commons-setup --gui                  # 127.0.0.1, random port, one-time token
installer/commons-setup --list
python3 -m unittest discover -s installer/commons_setup
python3 -m unittest discover -s installer/gui
node installer/build-catalog.mjs [--check]    # regenerate installer/catalog.json
```

Flags: `--select a,b`, `--config file.json` (keys `select`, `domain`, `org_name`, `admin_email`, `admin_username`, `vars`), `--dry-run`, `--gui`, `--yes`, `--domain`, `--org-name`, `--admin-email`, `--admin-username`, `--catalog`, `--source`, `--list`. Without `--select` on a terminal you get a numbered checklist (number toggles, `?N` shows sovereignty facts, `a` accepts) and then a confirm screen. Off a terminal, `--yes` is required to install.

## Contract: `resolve()` and `Plan`

```python
resolve(catalog: dict, selection: Iterable[str], *, domain="example.org", org_name=None,
        admin_email=None, admin_username=None, extra_vars=None) -> Plan   # pure

@dataclass
class Plan:
    selected: list[str]              # component ids, core first, dependency order
    pacman: list[str]                # packages, install with --needed
    containers: list[dict]           # {name, image, pin, unit, envFile, volumes, dirs}; pin is exact
    units: list[str]                 # systemd units to enable, in start order
    files_to_render: list[dict]      # {src, dest, mode, owner, group, backup}; src ending .tmpl is rendered
    secrets_to_generate: list[str]   # names; derived from requiredEnv and component secrets
    capability_providers: dict[str,str]   # interface -> plugin id, for the org config
    first_admin: dict | None         # {username, email, password_secret}
    warnings: list[str]
    external_services: list[dict]    # {component, name, defaultEnabled, optional, purpose, dataShared, exitPath}
    # additive, safe to ignore:
    domain, plugin_ids, env_files, vars, databases, dirs, commands, compose,
    org_config, sovereignty, ports, unit_owner      # and Plan.to_dict()
```

`ResolveError(message, unknown, conflicts)` is raised for unknown ids and for two components that provide the same interface or claim the same port. Core (postgres, identity, portal, nginx) is always in `selected`. Docker and `docker.service` are added when any container is selected. `COMMONS_ENABLED_PLUGINS` is written as `none` when no plugin is selected, because the API treats an empty value as its default set.

Other helpers: `load_catalog, defaults, core_ids, closure, find_conflicts, toggle, derive_org_vars`. Apply side: `apply.apply_plan(plan, executor, *, source, selection=None, only=None)`; executors are `SystemExecutor`, `DryRunExecutor` (read-only probes run, mutations are printed, file contents never printed) and `FakeExecutor` (tests).

## Apply steps

Each step checks before it acts and is skipped when already done, so a failed run is resumed by running again: preflight, secrets, selection record, packages, release unpack, postgres, docker, containers, dirs, tls, derived values, render, services, migrations, app, nginx, extra commands, first admin. Secrets live in `/etc/commons/secrets.json` (0600) and are never logged; env files under `/etc/commons/` are 0600. A self-signed certificate is made only when none exists. The first admin is created through lldap's HTTP API; the generated password is written to `/etc/commons/first-admin-password` (0600) and not printed.

## Package versus container, per component

Checked with `pacman -Si` (never `-Sy`) on 2026-12-17.

| Component | Choice | Why |
|---|---|---|
| PostgreSQL | pacman `postgresql` | In the repos. |
| nginx, openssl, nodejs, npm | pacman | In the repos. |
| Session store | pacman `valkey` | `redis` is not in the official repos; Valkey speaks the same protocol. |
| lldap | container `lldap/lldap:v0.6.4` | Not in the official repos. |
| Authelia | container `authelia/authelia:4.38.19` | Not in the official repos. |
| NocoDB | container `nocodb/nocodb:2026.10.2` | Not in the official repos. Pinned to the release the reference deployment runs (2026-12). Releases before 2026.08.2 and from it on differ in how the SPA resolves its workspace under a sub-path; the SSO bridge handles both. |
| Nextcloud | container `nextcloud:34.0.7-apache` | Arch ships 35; the plugin supports 33-34. |
| Mail (Stalwart) | container `stalwartlabs/stalwart:v0.15.5` | Arch ships 1.x; the repo's config template targets 0.15. |
| Forum | containers `dessalines/lemmy:0.19.22`, `dessalines/lemmy-ui:0.19.22`, `asonix/pictrs:0.5.24` | Not in the official repos. pict-rs tag taken from the repo template, not registry-checked. |
| Learning (Moodle), compute | commands from the deploy templates | No package; see `catalog.json`. |

Containers use `--network host`. Docker Hub tags for lldap, authelia, nocodb, stalwart, lemmy and nextcloud were confirmed to exist; none is `latest`.

## Known gaps and risks

- Untested on real hardware; tests use a fake executor.
- Wiring Nextcloud `user_oidc` to Authelia is not done by the installer.
- The Stalwart template hard-codes a Let's Encrypt cert path; the installer reads the key from `/etc/ssl/<domain>/privkey.pem`.
- The Authelia template binds as `uid=${LLDAP_BIND_DN},ou=system`; lldap's admin is normally `uid=admin,ou=people`. Worth checking in `deploy/`.
- `deploy/bare-metal/nginx/cloud.conf.tmpl` assumes native php-fpm; `templates/cloud-proxy.conf.tmpl` proxies to the container instead. A proxy-mode template in `deploy/` would be cleaner.
- `COMMONS_LEARN_WS_TOKEN` is minted by `install.sh` and must be copied in by hand.
- Mail relay is not configured by default. The forum uses stock lemmy-ui.
- `live-whisper` and `nllb` sidecars have no plugin manifest and are not in the catalog.
- Nextcloud's mounted Apache config and `/app/lldap_set_password` are unverified assumptions.

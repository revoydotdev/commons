# Forum stack infrastructure

Host-level Lemmy stack for Commons: a templated Lemmy config, compose stack,
systemd units, privacy-settings enforcement and the admin-to-moderator sync
timer. The matching HTTP perimeter lives in
`deploy/bare-metal/nginx/forum.conf.tmpl`; the SSO bridge lives in
`plugins/forum/sso-bridge/`.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Rendered layout

| Target path | Source | Mode / owner |
|---|---|---|
| `/etc/lemmy/docker-compose.yml` | `docker-compose.yml.tmpl` | 0644 root:root |
| `/etc/lemmy/config.hjson` | `config.hjson.tmpl` | 0640, **uid 1000** (the container's `lemmy` user) |
| `/etc/lemmy/lemmy.env` | `lemmy.env.example` | 0600 root:root |
| `/etc/lemmy/admin.env` | `admin.env.example` | 0600 root:root |
| `/usr/local/lib/lemmy/apply-site-settings.sh` | `apply-site-settings.sh` | 0755 root:root |
| `/usr/local/lib/lemmy/sync-admin-mods.py` | `sync-admin-mods.py` | 0755 root:root |
| `/etc/systemd/system/commons-lemmy.service` | `commons-lemmy.service` | 0644 root:root |
| `/etc/systemd/system/commons-lemmy-admin-mods.service` | `commons-lemmy-admin-mods.service` | 0644 root:root |
| `/etc/systemd/system/commons-lemmy-admin-mods.timer` | `commons-lemmy-admin-mods.timer` | 0644 root:root |
| `/var/lib/lemmy/pictrs` | created by deploy | 0991:0991 |
| `/var/lib/lemmy/extra_themes` | operator-provided theme | 0755 root:root |

Template variables used when rendering: `${ORG_DOMAIN}`, `${ORG_NAME}`,
`${FORUM_HOST}`, `${COMMONS_HOST}`, `${LEMMY_ADMIN_USER}`,
`${LEMMY_ADMIN_PASSWORD}`, `${LEMMY_ADMIN_EMAIL}`, `${LEMMY_VERSION}`,
`${LEMMY_UI_IMAGE}`. Never render secret values into files under version
control.

Ports are all loopback: Lemmy `8536`, lemmy-ui `1236`, pict-rs `8537`, SSO
bridge `5051`. pict-rs must not use its default `8080`, which another Commons
app may bind under host networking.

## Read this first: site settings are database state

`private_instance`, `federation_enabled`, `registration_mode`,
`enable_downvotes`, `require_email_verification`, `captcha_enabled` and
`default_theme` are `local_site` database columns, not `config.hjson` keys.
They do not survive a database rebuild, cannot be version-controlled as config,
and default to `private_instance: false` — member content world-readable.

`apply-site-settings.sh` reasserts them via `PUT /api/v3/site` on every start
(`ExecStartPost` on `commons-lemmy.service`). It reads back the response and
fails the unit rather than leave the forum serving with unknown privacy
settings. After a database rebuild, restart the unit and confirm the
`apply-site-settings` lines in the journal.

`federation_enabled` is read at startup: changing it in the database does not
retire live ActivityPub routes, so restart the unit after a change.

## Access model

```
member clicks the portal Forum tile
  → https://${FORUM_HOST}/commons-sso
  → nginx auth_request → Authelia (one_factor + group:cap-lemmy)
  → bridge :5051 reads Remote-User / Remote-Email / Remote-Groups
  → logs in, or registers the account on first visit
  → Set-Cookie: jwt=… (session cookie) → 302 into the forum
```

- Identity is keyed on the lldap uid (`Remote-User`), not email: email is
  mutable, the uid is not.
- The perimeter is nginx, not the cookie. Lemmy JWTs have no `exp` claim and
  cannot be revoked, so `auth_request` runs on every request; a valid JWT with
  no Authelia session is refused. Revoking `cap-lemmy` takes effect within
  Authelia's `refresh_interval`.
- `cap-lemmy` is granted to every member at provisioning via
  `ldapService.DEFAULT_MEMBER_CAPABILITIES` and stays revocable from the
  Permissions Manager like any other capability.
- `commons-lemmy-sso.service` and `commons-nocodb-sso.service` must not carry
  `After=authelia.service`: the ordering cycle through `multi-user.target`
  makes systemd silently disable the unit.
- The break-glass account in `admin.env` is a service identity, not a member
  address. A member's own email on the setup admin blocks their SSO account
  (`email_already_exists`) and consumes their preferred username.
- No SMTP is configured, deliberately: under SSO nobody uses verification or
  password reset. It also means `save_user_settings` cannot change an email
  (`no_email_setup`).

## Admin moderators

Lemmy does not add site admins to a community's moderator list, so each new
community would list only its creator. `commons-lemmy-admin-mods.timer` runs
`sync-admin-mods.py` every 5 minutes, listing every site admin (except the
break-glass account) as a moderator of every local community. It is additive
only: it never removes a moderator, and demoting an admin does not strip
community roles.

## Common operations

```bash
# Health
sudo docker ps --filter name=lemmy
curl -fsS http://127.0.0.1:8536/api/v3/site >/dev/null && echo lemmy-ok

# Reassert site settings / list admin-mods sync result
sudo systemctl restart commons-lemmy.service
sudo systemctl start commons-lemmy-admin-mods.service
sudo journalctl -u commons-lemmy -u commons-lemmy-admin-mods -n 20 -o cat
```

## Gotchas

- `config.hjson` must be owned by uid 1000. The image runs as `lemmy`
  (uid 1000); `0640 root:root` yields `Permission denied (os error 13)` and a
  crash loop with no other explanation.
- `registration_mode` defaults to `require_application`. The SSO bridge cannot
  create accounts until it is `Open`, which is safe only because nginx gates
  every forum route.
- `pictrs` runs as uid/gid 991 and stores images in `/var/lib/lemmy/pictrs`.
- Keep `LEMMY_VERSION`, the UI image tag and any theme build pinned together.

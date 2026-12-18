# Authelia deployment profile

Authelia is the single sign-on gate behind nginx forward-auth and the OIDC
identity provider for the cloud stack. It binds only loopback (`127.0.0.1:9091`)
and authenticates users against lldap.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Files

| File | Target |
|---|---|
| `configuration.yml.tmpl` | `/etc/authelia/configuration.yml` (0640 root:root) |

Render the template with the deployment variables listed at the top of
`configuration.yml.tmpl`. Keep rendered output and secret values out of
version control.

## Behaviour

- `access_control.default_policy` is `deny`; every protected host needs an
  explicit rule. The forum rule requires membership in `group:cap-lemmy`, so
  revoking that capability takes effect within `refresh_interval` (5m).
- The session cookie is shared on `${ORG_DOMAIN}` so one login covers the portal
  and its applications; remember-me is `7d`, inactivity `30m`, absolute session
  expiry `12h`.
- Forward-auth responses return `Remote-User` (lldap uid), `Remote-Email` and
  `Remote-Groups`; downstream SSO bridges key identity on the immutable uid,
  not on mutable email.
- `notifier.smtp` uses the loopback Stalwart submission listener on port 465
  with TLS; the mail relay is configured in `deploy/bare-metal/stalwart/`.

## Hardening

- Keep the listener on loopback and terminate TLS at nginx.
- Load secret values from a root-only environment or secret file at render
  time; do not store populated secrets in the repository.
- Keep the configuration owned by root, mode 0640, and set the Redis password
  in the same secret source.
- `regulation` bans a user for 5 minutes after 5 failed attempts in 2 minutes.

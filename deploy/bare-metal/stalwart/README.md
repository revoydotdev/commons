# Stalwart mail deployment profile

Stalwart 0.15.x (`stalwart-mail.service`) stores mail data in RocksDB under
`/var/lib/stalwart-mail` and logs to the journal. The settings database is
authoritative; Stalwart rewrites `config.toml` itself as flat dotted keys and
strips comments, so edit settings through the admin API
(`127.0.0.1:8443`) and then reload, or treat the rendered template as the
initial configuration only. Parse the file with a TOML parser, never by
grepping for section headers.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Files

| File | Target |
|---|---|
| `config.toml.tmpl` | `/etc/stalwart-mail/config.toml` (0640 root:root) |

Template variables are listed by the `STALWART_*`, `ORG_DOMAIN`, `MAIL_HOST`,
`SMTP_RELAY_HOST`, `MAIL_RELAY_USER`, `SUPPORT_FORWARD_ADDRESS` and
`MEMBERS_FORWARD_ADDRESS` placeholders in the template. Secrets (fallback
admin secret, TLS private key, DKIM private keys) are filled from deployment
secrets during rendering and are never committed.

## Listeners

| Listener | Bind | Notes |
|---|---|---|
| `lmtp` | `127.0.0.1:24` | Loopback inbound delivery; no auth. |
| `nextcloud` | `127.0.0.1:25` | Loopback relay for the cloud stack; no auth. |
| `submission` | `[::]:587` | STARTTLS + auth; firewall to loopback/LAN only. |
| `submissions` | `[::]:465` | Implicit TLS; public submission. |
| `imap` / `imaptls` | `:143` / `:993` | Plain IMAP firewalled; only implicit TLS is public. |
| `sieve` | `:4190` | Firewalled. |
| `https` | `127.0.0.1:8443` | Admin API / webadmin, loopback only. |

## Outbound routing and hardening

- Route local domains to `local` and all external recipients through the
  configured relay (`${SMTP_RELAY_HOST}:587`, STARTTLS, auth as
  `${MAIL_RELAY_USER}@${ORG_DOMAIN}`). Do not use legacy pre-0.13
  `[queue.outbound] next-hop` keys — they are ignored.
- Auth mechanisms are `plain`/`login` over TLS only; `allow-plain-text =
  false`, `must-match-sender = true`.
- Session message limit is raised for authenticated and loopback-relay
  sessions so calendar invites with many recipients are not refused.
- The sieve forwarding script in the template keeps placeholder destination
  addresses; supply real forwarders at render time instead of committing
  personal addresses.
- Publish or disable Stalwart DKIM selectors; if the selectors are not in DNS,
  signing produces failed signatures even though the relay signs with its own
  aligned DKIM.
- Monitor the queue and delivery failures via the `commons_stalwart_*`
  textfile metrics and the queue-stuck runbook.

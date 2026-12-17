# Bare-metal deployment

Templated, hardening-first assets for running Plinth directly on a Linux host
with systemd, nginx, Authelia, and Prometheus. Everything here is neutral:
replace every `CHANGE_ME` value and `example.org` placeholder before use, and
never commit a populated environment file.

## Layout

| Path | Purpose |
| --- | --- |
| `/opt/plinth` | Immutable Plinth release (this repository or a built archive). |
| `/etc/plinth/plinth.env` | Runtime configuration and secrets, `root:root`, mode `0600`. |
| `/var/lib/plinth` | Durable state, created and owned by systemd (`StateDirectory=plinth`). |
| `/etc/systemd/system/plinth-api.service` | API unit, installed from `plinth-api.service`. |
| `/etc/systemd/system/plinth-worker.service` | Durable job worker unit, installed from `plinth-worker.service`. |
| `/etc/nginx/conf.d/plinth.conf` | Rendered forward-auth vhost, from `nginx-vhost.conf.tmpl`. |
| `/etc/prometheus/rules/plinth-alerts.yml` | Alert rules, installed from `deploy/monitoring/alerts.yml`. |

Prerequisites: Node.js 20 or newer at `/usr/bin/node`, systemd, nginx, a
running Authelia instance and lldap directory, and any upstream applications
whose plugins are enabled. Prometheus and Alertmanager are optional but
recommended.

## 1. Install the release and configuration

Unpack the release into `/opt/plinth` and create the configuration directory:

```sh
install -d -m 0755 /opt/plinth
install -d -m 0750 -o root -g root /etc/plinth
install -m 0600 -o root -g root /dev/null /etc/plinth/plinth.env
```

Populate `/etc/plinth/plinth.env` with the `PLINTH_*` variables required by
your enabled modules and plugins, for example:

```dotenv
PLINTH_ORG_DOMAIN=example.org
PLINTH_CONFIG_PATH=/etc/plinth/org.config.json
PLINTH_ENABLED_PLUGINS=nocodb,nextcloud,mail
HOST=127.0.0.1
PORT=5000
PLINTH_WORKER_ID=plinth-1
# Optional, for the tables-native and compute plugins (see docs/ARCHITECTURE.md):
# DATABASE_URL=postgres://plinth@127.0.0.1:5432/plinth
# PLINTH_ADMIN_TOKEN_FILE=/etc/plinth/admin.token
# PLINTH_COMPUTE_SERVICE_TOKEN_FILE=/etc/plinth/compute-service.token
# PLINTH_COMPUTE_NODE_TOKENS_FILE=/etc/plinth/compute-node-tokens.json
# Portal sign-in and /graphql viewers (see docs/GATEWAY.md, Authentication):
# PLINTH_SESSION_SECRET_FILE=/etc/plinth/session.secret
# PLINTH_VIEWER_TOKENS_FILE=/etc/plinth/viewer-tokens.json
# PLINTH_TRUST_FORWARD_AUTH=true
# PLINTH_TRUSTED_PROXIES=127.0.0.1
```

To choose providers, add `"capabilityProviders": { "tables/v1": "tables-native" }` to
`org.config.json` and list the plugin ids in `PLINTH_ENABLED_PLUGINS`. The API runs the
baseline migrations and those of enabled plugins at start when `DATABASE_URL` is set.

The API reads `HOST`/`PORT` (defaults `127.0.0.1:5000`), `PLINTH_CONFIG_PATH`
(or inline `PLINTH_CONFIG` JSON), and `PLINTH_ENABLED_PLUGINS`. Add
upstream/client secrets only for the plugins you enable. The systemd units load
this file as root before dropping to an ephemeral `DynamicUser`, so the service
process never needs write access to `/etc/plinth`.

## 2. Install the systemd units

```sh
install -m 0644 deploy/bare-metal/plinth-api.service /etc/systemd/system/plinth-api.service
install -m 0644 deploy/bare-metal/plinth-worker.service /etc/systemd/system/plinth-worker.service
systemctl daemon-reload
systemctl enable --now plinth-api.service plinth-worker.service
systemctl status plinth-api.service plinth-worker.service
```

Both units use `DynamicUser=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`,
a private `/tmp`, a restricted system-call filter, and an empty capability
bounding set. `/var/lib/plinth` is the only writable state directory; the
release tree and `/etc` are read-only to the services. Check `journalctl -u
plinth-api -u plinth-worker` after first start.

The API listens on loopback port `5000` by default (override `HOST`/`PORT`
in the environment file if your topology differs). The worker runs
`apps/api/src/worker.mjs`, reads `PLINTH_WORKER_ID` and `PLINTH_JOB_POLL_MS`,
and shares the durable job contract with the API. Scale workers by starting
additional instances with distinct worker IDs.

## 3. Render the nginx vhost

Place the TLS certificate and key at
`/etc/ssl/<ORG_DOMAIN>/fullchain.pem` and `/etc/ssl/<ORG_DOMAIN>/privkey.pem`,
then render the template with only `${ORG_DOMAIN}` substituted:

```sh
ORG_DOMAIN=example.org envsubst '${ORG_DOMAIN}' \
  < deploy/bare-metal/nginx-vhost.conf.tmpl \
  > /etc/nginx/conf.d/plinth.conf
nginx -t && systemctl reload nginx
```

The vhost:

- redirects HTTP to HTTPS;
- authorizes every request with an internal subrequest to Authelia at
  `https://auth.${ORG_DOMAIN}/api/authz/auth-request`;
- forwards verified `Remote-User`, `Remote-Email`, `Remote-Name`, and
  `Remote-Groups` headers (and `X-Forwarded-*` equivalents) to the API on
  `127.0.0.1:5000`;
- overwrites any client-supplied identity headers;
- returns `403` for `/api/metrics`, which is scraped directly from the API.

If you expose additional plugin launch paths (for example an SSO bridge or a
subdomain such as `cloud.${ORG_DOMAIN}`), add separate server blocks that
reuse the same `_plinth_authz` pattern and the bridge's `/verify` location.
Keep the internal auth location out of any public `location` block.

## 4. Monitoring

Install the alert rules and Prometheus configuration, then adjust the
Alertmanager target and scrape target to match your topology:

```sh
install -d -m 0755 /etc/prometheus/rules
install -m 0644 deploy/monitoring/alerts.yml /etc/prometheus/rules/plinth-alerts.yml
install -m 0644 deploy/monitoring/prometheus.yml /etc/prometheus/prometheus.yml
promtool check config /etc/prometheus/prometheus.yml
systemctl reload prometheus
```

`deploy/monitoring/prometheus.yml` scrapes
`http://plinth-api:5000/api/metrics`. On a single bare-metal host with
Prometheus running locally, change the target to `127.0.0.1:5000`; in a
container network, `plinth-api:5000` resolves to the API service. The alert
rules cover:

| Alert | Condition |
| --- | --- |
| `PlinthDeadLetterJobs` | Dead-letter job count stays above zero. |
| `PlinthPluginDriftDetected` | Reconciliation reports drifted items for a plugin. |
| `PlinthHealthDownOrUnknown` | Aggregate health is `down` or `unknown`. |
| `PlinthJobWorkerStale` | A worker heartbeat is older than five minutes. |

Operator procedures live in [`docs/RUNBOOKS.md`](../../docs/RUNBOOKS.md).

## 5. Upgrades and backups

1. Back up `/etc/plinth/plinth.env` (to a secret store, not the repo), the
   state under `/var/lib/plinth`, and any upstream databases.
2. Stop the worker first, then the API, or run the release's migration steps
   according to the target version.
3. Replace `/opt/plinth` with the new release, reload systemd if unit files
   changed, and start the API and worker.
4. Verify health and reconciliation through the operator API or the ops
   module, and confirm alerts clear. For Nextcloud, run the plugin's
   `checkUpgradeGuard` before upgrading; see the Nextcloud runbook.

## Security checklist

- `/etc/plinth/plinth.env` is owned by root and mode `0600`; secrets are
  injected from a secret store or deployment tooling, never committed.
- Only loopback or a private interface is exposed by the API and plugins; nginx
  is the only public ingress.
- Authelia is the single authentication authority; Plinth never stores member
  passwords.
- The hardening directives in the units are not weakened for convenience. If
  an integration needs an extra path, add the narrowest `ReadWritePaths=` entry
  and document why.
- Keep `scrub:check` green for every repository edit.

## License

AGPL-3.0-or-later, copyright SL Revoy / Plinth contributors.

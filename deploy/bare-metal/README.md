# Bare-metal deployment

Templated, hardening-first assets for running Commons directly on a Linux host
with systemd, nginx, Authelia, and Prometheus. Everything here is neutral:
replace every `CHANGE_ME` value and `example.org` placeholder before use, and
never commit a populated environment file.

## Layout

| Path | Purpose |
| --- | --- |
| `/opt/commons` | Immutable Commons release (this repository or a built archive). |
| `/etc/commons/commons.env` | Runtime configuration and secrets, `root:root`, mode `0600`. |
| `/var/lib/commons` | Durable state, created and owned by systemd (`StateDirectory=commons`). |
| `/etc/systemd/system/commons-api.service` | API unit, installed from `commons-api.service`. |
| `/etc/systemd/system/commons-worker.service` | Durable job worker unit, installed from `commons-worker.service`. |
| `/etc/nginx/conf.d/commons.conf` | Rendered forward-auth vhost, from `nginx-vhost.conf.tmpl`. |
| `/etc/prometheus/rules/commons-alerts.yml` | Alert rules, installed from `deploy/monitoring/alerts.yml`. |

Prerequisites: Node.js 20 or newer at `/usr/bin/node`, systemd, nginx, a
running Authelia instance and lldap directory, and any upstream applications
whose plugins are enabled. Prometheus and Alertmanager are optional but
recommended.

## 1. Install the release and configuration

Unpack the release into `/opt/commons` and create the configuration directory:

```sh
install -d -m 0755 /opt/commons
install -d -m 0750 -o root -g root /etc/commons
install -m 0600 -o root -g root /dev/null /etc/commons/commons.env
```

Populate `/etc/commons/commons.env` with the `COMMONS_*` variables required by
your enabled modules and plugins, for example:

```dotenv
COMMONS_ORG_DOMAIN=example.org
COMMONS_CONFIG_PATH=/etc/commons/org.config.json
COMMONS_ENABLED_PLUGINS=nocodb,nextcloud,mail
HOST=127.0.0.1
PORT=5000
COMMONS_WORKER_ID=commons-1
# Optional, for the tables-native and compute plugins (see docs/ARCHITECTURE.md):
# DATABASE_URL=postgres://commons@127.0.0.1:5432/commons
# COMMONS_ADMIN_TOKEN_FILE=/etc/commons/admin.token
# COMMONS_COMPUTE_SERVICE_TOKEN_FILE=/etc/commons/compute-service.token
# COMMONS_COMPUTE_NODE_TOKENS_FILE=/etc/commons/compute-node-tokens.json
# Portal sign-in and /graphql viewers (see docs/GATEWAY.md, Authentication):
# COMMONS_SESSION_SECRET_FILE=/etc/commons/session.secret
# COMMONS_VIEWER_TOKENS_FILE=/etc/commons/viewer-tokens.json
# COMMONS_TRUST_FORWARD_AUTH=true
# COMMONS_TRUSTED_PROXIES=127.0.0.1
```

To choose providers, add `"capabilityProviders": { "tables/v1": "tables-native" }` to
`org.config.json` and list the plugin ids in `COMMONS_ENABLED_PLUGINS`. The API runs the
baseline migrations and those of enabled plugins at start when `DATABASE_URL` is set.

The API reads `HOST`/`PORT` (defaults `127.0.0.1:5000`), `COMMONS_CONFIG_PATH`
(or inline `COMMONS_CONFIG` JSON), and `COMMONS_ENABLED_PLUGINS`. Add
upstream/client secrets only for the plugins you enable. The systemd units load
this file as root before dropping to an ephemeral `DynamicUser`, so the service
process never needs write access to `/etc/commons`.

## 2. Install the systemd units

```sh
install -m 0644 deploy/bare-metal/commons-api.service /etc/systemd/system/commons-api.service
install -m 0644 deploy/bare-metal/commons-worker.service /etc/systemd/system/commons-worker.service
systemctl daemon-reload
systemctl enable --now commons-api.service commons-worker.service
systemctl status commons-api.service commons-worker.service
```

Both units use `DynamicUser=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`,
a private `/tmp`, a restricted system-call filter, and an empty capability
bounding set. `/var/lib/commons` is the only writable state directory; the
release tree and `/etc` are read-only to the services. Check `journalctl -u
commons-api -u commons-worker` after first start.

The API listens on loopback port `5000` by default (override `HOST`/`PORT`
in the environment file if your topology differs). The worker runs
`apps/api/src/worker.mjs`, reads `COMMONS_WORKER_ID` and `COMMONS_JOB_POLL_MS`,
and shares the durable job contract with the API. Scale workers by starting
additional instances with distinct worker IDs.

## 3. Render the nginx vhost

Place the TLS certificate and key at
`/etc/ssl/<ORG_DOMAIN>/fullchain.pem` and `/etc/ssl/<ORG_DOMAIN>/privkey.pem`,
then render the template with only `${ORG_DOMAIN}` substituted:

```sh
ORG_DOMAIN=example.org envsubst '${ORG_DOMAIN}' \
  < deploy/bare-metal/nginx-vhost.conf.tmpl \
  > /etc/nginx/conf.d/commons.conf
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
reuse the same `_commons_authz` pattern and the bridge's `/verify` location.
Keep the internal auth location out of any public `location` block.

## 4. Monitoring

Install the alert rules and Prometheus configuration, then adjust the
Alertmanager target and scrape target to match your topology:

```sh
install -d -m 0755 /etc/prometheus/rules
install -m 0644 deploy/monitoring/alerts.yml /etc/prometheus/rules/commons-alerts.yml
install -m 0644 deploy/monitoring/prometheus.yml /etc/prometheus/prometheus.yml
promtool check config /etc/prometheus/prometheus.yml
systemctl reload prometheus
```

`deploy/monitoring/prometheus.yml` scrapes
`http://commons-api:5000/api/metrics`. On a single bare-metal host with
Prometheus running locally, change the target to `127.0.0.1:5000`; in a
container network, `commons-api:5000` resolves to the API service. The alert
rules cover:

| Alert | Condition |
| --- | --- |
| `CommonsDeadLetterJobs` | Dead-letter job count stays above zero. |
| `CommonsPluginDriftDetected` | Reconciliation reports drifted items for a plugin. |
| `CommonsHealthDownOrUnknown` | Aggregate health is `down` or `unknown`. |
| `CommonsJobWorkerStale` | A worker heartbeat is older than five minutes. |

Operator procedures live in [`docs/RUNBOOKS.md`](../../docs/RUNBOOKS.md).

## 5. Upgrades and backups

1. Back up `/etc/commons/commons.env` (to a secret store, not the repo), the
   state under `/var/lib/commons`, and any upstream databases.
2. Stop the worker first, then the API, or run the release's migration steps
   according to the target version.
3. Replace `/opt/commons` with the new release, reload systemd if unit files
   changed, and start the API and worker.
4. Verify health and reconciliation through the operator API or the ops
   module, and confirm alerts clear. For Nextcloud, run the plugin's
   `checkUpgradeGuard` before upgrading; see the Nextcloud runbook.

## Security checklist

- `/etc/commons/commons.env` is owned by root and mode `0600`; secrets are
  injected from a secret store or deployment tooling, never committed.
- Only loopback or a private interface is exposed by the API and plugins; nginx
  is the only public ingress.
- Authelia is the single authentication authority; Commons never stores member
  passwords.
- The hardening directives in the units are not weakened for convenience. If
  an integration needs an extra path, add the narrowest `ReadWritePaths=` entry
  and document why.
- Keep `scrub:check` green for every repository edit.

## License

AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

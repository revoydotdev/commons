# Runbook — NginxEdge5xxHigh / NginxEdge4xxFlood / NginxEdgeMetricsStale

Edge-level status codes, measured by nginx itself.

## Why these exist

Prometheus used to be blind to a single status code nginx served.
The portal's prom-client metrics only count requests that reach Node, and
`nginx-prometheus-exporter` is stub_status — connections and a total request
count, no status codes. So every error nginx answered alone was invisible:

- 33,335 `POST /jobs/listen` → 405 in one 12h window, from a NocoDB poll loop.
- 397 `/commons-sso` → 500, from scanners hitting the bare public IP.

Neither moved a single alert. The first surfaced only because the ops digest
reported an implausible error count and someone went looking.

These are **not** duplicates of `Http5xxHigh`. That one measures the app; these
measure the edge. The gap between them is the diagnostic.

## Reading the pair

| Http5xxHigh | NginxEdge5xxHigh | Meaning |
|---|---|---|
| firing | firing | The app is erroring and nginx is passing it through. Start at the app. |
| quiet | firing | nginx or a non-portal upstream is failing — the app never saw these. 502/504 with `commons-api` down, a broken `auth_request`, a misrouted location. |
| firing | quiet | Low absolute volume, or errors on a route the timing log does not cover (it is scoped to the commons vhost, **not** `forum.`). |

## First look

```bash
# Which status codes, and how fast?
${COMMONS_HOST} "curl -s 'http://127.0.0.1:9099/api/v1/query?query=sum(rate(commons_nginx_responses_by_status_total[5m]))by(status)'"

# Then the paths behind them — the metric is deliberately path-free.
${COMMONS_HOST} "sudo grep -oE '\"[A-Z]+ [^ ]+' /var/log/nginx/access.log | tail -2000 | sort | uniq -c | sort -rn | head"
${COMMONS_HOST} "sudo awk '\$9>=500' /var/log/nginx/access.log | tail -20"
```

The metric carries no URI on purpose: `commons-timing.json` is
privacy-minimised (no URI, client IP, referrer, user agent, or cookies) and
paths are unbounded cardinality. The alert tells you a class is spiking; the
access log tells you what.

## NginxEdge4xxFlood — likely causes

Almost always a client retry loop against a path nginx refuses, not an attack.

- **A root-absolute SPA request with no matching location.** The precedent:
  NocoDB's dashboard polls `POST /jobs/listen` at the domain root instead of
  under `/nocodb/`. With no `/jobs/` location it fell to the SPA fallback, and
  nginx answers 405 because you cannot POST to a static file. Fixed by
  proxying it, like `/api/v[12]/`, `/socket.io/` and `/_nuxt/` before it. If a
  new 405 flood appears, suspect the same class first and check the `Referer`.
- **A scanner sweep** — check whether the source IPs are diverse and the paths
  are WordPress-shaped. fail2ban should be catching these; cross-check
  `/var/log/fail2ban.log`.

## NginxEdge5xxHigh — likely causes

- **The backend is down or slow** → 502/504. Check `systemctl status
  commons-api` and see [portal-down.md](./portal-down.md).
- **An `auth_request` subrequest is failing.** Authelia answers 400 for a Host
  it does not know, and nginx converts that to 500. This was the entire cause
  of the `/commons-sso` 500s: `forum.` was the accidental default server, so every
  unknown or raw-IP Host was funnelled into its gate. A `default_server`
  returning 444 now absorbs those, so a recurrence means a *real* Host is
  reaching the gate wrongly.
- **php-fpm pool exhaustion** on `/cloud/*` — see
  `docs/infra/php-fpm/README.md`.

## NginxEdgeMetricsStale

Edge status codes are unmonitored again. Check in order:

```bash
${COMMONS_HOST} "systemctl status commons-nginx-edge.timer commons-nginx-edge.service"
${COMMONS_HOST} "journalctl -u commons-nginx-edge -n 30 --no-pager"
${COMMONS_HOST} "curl -s 'http://127.0.0.1:9099/api/v1/query?query=commons_nginx_edge_read_ok'"
```

`commons_nginx_edge_read_ok 0` means the probe ran but could not read
`/var/log/nginx/commons-timing.json` — check the file exists and the
`commons_timed_json` `access_log` directive is still in the vhost. The probe
deliberately republishes its previous counters rather than writing zeros in
that case, so a read failure never looks like a traffic drop.

## Rollback

The probe is additive and read-only. To stop it:

```bash
${COMMONS_HOST} "sudo systemctl disable --now commons-nginx-edge.timer"
```

Counters freeze; nothing else is affected. State lives in
`/var/lib/commons-monitoring/nginx-edge-state.json` — deleting it restarts the
counters at zero, which `rate()` handles as a normal counter reset.

## Related

- [Http5xxHigh](./http-5xx-high.md) — the app-level counterpart
- [portal-down.md](./portal-down.md), [target-down.md](./target-down.md)
- `docs/infra/monitoring/textfile-probes/nginx-edge-metrics.mjs`

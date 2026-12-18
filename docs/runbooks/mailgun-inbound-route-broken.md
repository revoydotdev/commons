# Runbook — MailgunInboundRouteBroken

`probe_success{job="blackbox_mailgun_route"} == 0` for 3m.

Inbound mail is how members reply to relay threads and how the listserv accepts
posts. If Mailgun's route stops pointing at the canonical webhook, mail is
accepted by Mailgun and then dropped on the floor — no bounce, no error, nothing
in the portal. That silence is why this alert exists.

## What the probe actually checks

The blackbox module `http_mailgun_route_healthz` fetches `/api/healthz` and
matches the body against `"mailgunInboundRoute":{"ok":true`. So it is red when
**either** the endpoint is unreachable **or** the endpoint says the route is
wrong. Those are very different incidents — separate them first.

`probeMailgunInboundRoute()` (`server/controllers/healthz.controller.js`) calls
the Mailgun API, then `assessMailgunInboundRoutes()` requires exactly one route
for the domain, forwarding or storing to the canonical **non-www**
`https://${ORG_DOMAIN}/api/webhooks/mailgun/inbound`.

## First look — which of the two is it?

```bash
${COMMONS_HOST} "curl -s -o /dev/null -w 'healthz http=%{http_code} in %{time_total}s\n' https://${ORG_DOMAIN}/api/healthz"
${COMMONS_HOST} "curl -s https://${ORG_DOMAIN}/api/healthz | python3 -m json.tool | grep -A5 mailgunInboundRoute"
```

- **HTTP 200 with `\"ok\": false`** → the route really is wrong, or the Mailgun API
  call failed. Read the `error` field, then see below.
- **Non-200, slow, or no answer** → this is not a Mailgun problem. `commons-api`
  is down or degraded; work `portal-down.md` instead.

A failed lookup is also logged, so there is a trace on the host:

```bash
${COMMONS_HOST} "sudo grep 'mailgun inbound route check failed' /var/www/${ORG_DOMAIN}/server/logs/combined.log | tail -20"
```

## If the route is genuinely wrong

List what Mailgun actually holds:

```bash
${COMMONS_HOST} "curl -s -u \"api:\$(sudo grep -oP 'MAILGUN_API_KEY=\K.*' /var/www/${ORG_DOMAIN}/server/.env.production | tr -d '\\\"')\" 'https://api.mailgun.net/v3/routes?limit=100' | python3 -m json.tool"
```

Two common failure shapes:

- **The action points at `www.`** — the www host 308-redirects to the apex, and a
  redirected webhook POST is a delivery Mailgun records as failed. Repoint the
  action at the non-www URL.
- **More than one domain-wide route** — duplicates make delivery
  order-dependent, so the assessment fails even when one of them is correct.
  Delete the extras until exactly one remains.

Fix in the Mailgun dashboard (Receiving → Routes), then confirm the probe
recovers within ~30s:

```bash
${COMMONS_HOST} "curl -s 'http://127.0.0.1:9115/probe?module=http_mailgun_route_healthz&target=https://${ORG_DOMAIN}/api/healthz' | grep ^probe_success"
```

## If it flapped for exactly one interval and cleared itself

A transient blip can produce this signature — recognise it before chasing
Mailgun. Symptoms: red for ~5 minutes, `/api/healthz` answering 200 in ~15ms
throughout, recovering with no intervention, several times a day.

The probe cached a *failed* Mailgun lookup for the same five minutes as a
successful one, so one transient blip became a guaranteed 5-minute red window —
longer than this alert's `for: 3m`. Failures now cache for 30s
(`MAILGUN_ROUTE_FAILURE_CACHE_MS`), so the next 15s scrape re-attempts and a
blip clears well inside the alert threshold.

If flapping like this returns, do **not** raise the alert's `for:` to hide it.
Check first that the negative TTL is still short, and that the Mailgun API is
answering inside the 2s `TIMEOUT_MS` — it normally responds in ~0.1s:

```bash
${COMMONS_HOST} "curl -s -o /dev/null -w '%{time_total}s http=%{http_code}\n' -u \"api:\$(sudo grep -oP 'MAILGUN_API_KEY=\K.*' /var/www/${ORG_DOMAIN}/server/.env.production | tr -d '\\\"')\" 'https://api.mailgun.net/v3/routes?limit=100'"
```

## Related

- `blackbox-probe-failing.md` — the generic probe alert; this one is deliberately
  excluded from it (`job!="blackbox_mailgun_route"`) so the two do not double-page.
- `docs/runbooks/email-relay-fix/README.md` — the inbound webhook itself, and the
  www-vs-apex outage that motivated the second half of this check.

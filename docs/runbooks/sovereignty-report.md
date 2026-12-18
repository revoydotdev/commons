# Runbook: Sovereignty report alerts

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Alerts

- `CommonsSovereigntyHostedShareHigh`: `commons_sovereignty_hosted_share > 0.5` for 1h.
- `CommonsSovereigntyReportUnknown`: `commons_sovereignty_status{status="unknown"} == 1` for 6h.
- `CommonsSovereigntyMetricsAbsent`: no `commons_sovereignty_status` series for 15m.

The report follows ADR-002. Unknown hardware is never counted as owned, and a
window with no usage data is `unknown`, not `ok`.

## First look

```bash
${COMMONS_HOST} "curl -s localhost:<api-port>/api/sovereignty | jq '{status, reasons, overall, flags}'"
```

`reasons` says why the status is not `ok`. The report holds no member data, so
it is safe to paste into a ticket.

## HostedShareHigh

1. Read `capabilities[].share`. Find which capability has a large `third-party` share.
2. Check the compute pool: are member or organisation nodes registered and healthy?
   Owned nodes offline means work falls through to a hosted fallback.
3. Check the group grants (`ai-captions`, `ai-translation`, `ai-transcription`). A group
   with `hardwarePolicy: 'allow-hosted-fallback'` permits hosted use. If that is not
   intended, set it back to `owned-only`; the change is recorded in the admin audit log.
4. If the hosted use is intended (for example a live event with no owned capacity),
   acknowledge the alert and raise `hostedThreshold` for the deployment instead of silencing it.

## ReportUnknown

Work through `reasons`:

- **No inference usage in the window.** Either nothing ran (no calls, no captions)
  or providers are not reporting. Confirm providers were passed the usage ledger
  as `usageSink` and that `commons_sovereignty_window_events` moves when AI is used.
  If nothing ran for six hours on a quiet deployment, this alert is expected; widen
  the window or accept it. Do not "fix" it by emitting synthetic events.
- **Hardware of unknown ownership.** Some node registered without an owner or an
  event carried `hardwareOwner: 'unknown'`. Find the node in the compute pool and
  set its owner (`member`, `organisation` or `third-party`). Past events stay unknown.
- **Providers without a sovereignty declaration.** A plugin still on contract v1,
  or a v2 plugin with no `sovereignty` block. Add the block (see `docs/PLUGIN-CONTRACT.md`).

## MetricsAbsent

1. `curl -s localhost:<api-port>/api/metrics | grep commons_sovereignty`. If empty, the
   report builder threw; check the API log for the error and the manifests passed to the app.
2. If the API runs a build older than this feature, deploy a current one.

## Rollback

The alerts are read-only. To disable one, remove its rule from
`deploy/monitoring/alerts.yml` and reload Prometheus. Nothing else changes.

# Runbook: Http5xxHigh

## Symptom
Portal 5xx responses > 1% of requests for ≥ 10m (`http_request_duration_seconds_count{status=~"5.."}`).

## First look
```
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/metrics | grep 'http_errors_total'"
${COMMONS_HOST} "sudo tail -n 150 /var/www/${ORG_DOMAIN}/server/logs/error.log"
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/api/healthz | python3 -m json.tool"
```
`http_errors_total{route,status}` pinpoints which route/status is spiking.

## Common causes
1. **Downstream dep down** — postgres or nocodb; check healthz `checks`.
2. **Unhandled exception on a route** — error.log stack traces; correlate the spiking `route` label.
3. **Bad deploy** — recent build regressed a handler; roll back (see PortalDown rollback).

## Fix
Fix the failing route/dependency. Alert clears when the 5xx ratio drops below 1%.

# Runbook: NocoDBHighErrorRate

## Symptom
Portal→NocoDB error rate > 5% of timed requests for ≥ 10m (`nocodb_request_errors_total` vs `nocodb_request_duration_seconds_count`).

## First look
```
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/metrics | grep nocodb_request_errors_total"
${COMMONS_HOST} "sudo tail -n 100 /var/www/${ORG_DOMAIN}/server/logs/error.log | grep -i nocodb"
${COMMONS_HOST} "sudo systemctl status nocodb --no-pager | head"
```
The `error_class` label tells you the failure mode: `422` (bad where/sort/fields), `redirect` (wrong NOCODB_BASE_URL — see NocoDBIntegrationRedirect), `5xx`/`4xx`, `timeout`, `json-parse`, `network`.

## Common causes
1. **422** — malformed query clause after a controller change. Error body shows `ERR_INVALID_FILTER`.
2. **timeout/network** — NocoDB overloaded or down; check `systemctl status nocodb` and host load.
3. **redirect** — `NOCODB_BASE_URL` traversing the auth gateway instead of `127.0.0.1:8080`.

## Fix
Address the dominant `error_class`. Alert clears automatically once the 5m error rate drops below 5%.

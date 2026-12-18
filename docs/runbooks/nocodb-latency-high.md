# Runbook: NocoDBLatencyHigh

## Symptom
p95 portal→NocoDB latency > 2s for ≥ 10m (`histogram_quantile(0.95, nocodb_request_duration_seconds_bucket)`). Directory/card reads feel sluggish; not necessarily erroring.

## First look
```
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/metrics | grep nocodb_request_duration_seconds_count"
${COMMONS_HOST} "sudo systemctl status nocodb --no-pager | head"
${COMMONS_HOST} "top -bn1 | head -15"
${COMMONS_HOST} "sudo -u postgres psql -d nocodb -c \"SELECT count(*) FROM pg_stat_activity WHERE datname='nocodb';\""
```

If `pg_stat_statements` is enabled, investigate the actual expensive statement
shape before adding an index:

Statement text can reveal schema and application details. Keep this output in
the restricted operator session and redact it before sharing. Capture a
baseline timestamp (or deliberately run `SELECT pg_stat_statements_reset()` at
the start of a controlled measurement window) so historic mixed traffic is not
mistaken for the current incident.

```
cat docs/infra/postgres/top-pg-stat-statements.sql | ${COMMONS_HOST} "sudo -u postgres psql -X -d nocodb"
```

Member Cards and NocoDB metadata are both in `nocodb`. If the extension is
absent, enable it through `docs/infra/postgres/enable-pg-stat-statements.sh`
in a maintenance window;
the setting requires a PostgreSQL restart.

## Common causes
1. **Host load / CPU contention** — NocoDB or Postgres starved; check `top`, load average.
2. **Slow NocoDB-base queries** — large table scans on member tables; check pg_stat_activity and `pg_stat_statements` in `nocodb`.
3. **Cache cold** — portal member-list cache evicted; transient after a deploy/restart.

## Fix
Relieve load (restart nocodb if wedged, investigate slow queries). Alert clears when p95 drops below 2s. Pair with PostgresConnectionsHigh if the bottleneck is DB-side.

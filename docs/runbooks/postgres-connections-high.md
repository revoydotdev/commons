# Runbook: PostgresConnectionsHigh

## Symptom
Total backends > 80% of `max_connections` (100) for ≥ 5m. The portal pool caps at 20, so this signals a leak, a storm, or another client exhausting slots.

## First look
```
${COMMONS_HOST} "sudo -u postgres psql -c \"SELECT datname, usename, state, count(*) FROM pg_stat_activity GROUP BY 1,2,3 ORDER BY 4 DESC;\""
${COMMONS_HOST} "sudo -u postgres psql -c \"SELECT count(*), max(now()-state_change) FROM pg_stat_activity WHERE state='idle in transaction';\""
```

## Common causes
1. **Idle-in-transaction leak** — a code path not releasing connections; identify by `application_name`/`datname`.
2. **Connection storm** — traffic spike or a misbehaving client opening many conns.
3. **Pool misconfig** — an app instance with too-large a pool.

## Fix
Terminate stuck backends if needed (`pg_terminate_backend`), fix the leaking path. Alert clears when backends drop below 80.

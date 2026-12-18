# Runbook: PostgresDown

## Symptom
`pg_up == 0` for ≥ 2m — postgres_exporter can connect to the cluster but reports it down, OR (paired with TargetDown) the exporter itself can't reach Postgres.

## First look
```
${COMMONS_HOST} "sudo systemctl status postgresql --no-pager | head -20"
${COMMONS_HOST} "sudo systemctl status prometheus-postgres-exporter --no-pager | head"
${COMMONS_HOST} "sudo -u postgres psql -c 'SELECT 1'"
${COMMONS_HOST} "sudo journalctl -u postgresql -n 60 --no-pager"
```

## Common causes
1. **Cluster crashed / not started** — `sudo systemctl restart postgresql`.
2. **Exporter down** — if `pg_up` is ABSENT (not 0), it's the exporter; TargetDown{job="postgres"} fires. `sudo systemctl restart prometheus-postgres-exporter`.
3. **Disk full** — Postgres refuses writes; see DiskSpaceLow.
4. **Connection exhaustion** — see PostgresConnectionsHigh.

## Fix
Restore the cluster; the portal (`commons-api`) reconnects via its pool automatically. Confirm `pg_up 1` and healthz `checks.postgres.ok`.

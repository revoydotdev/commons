# Runbook: TargetDown

## Symptom
`up == 0` for ≥ 3m for some scrape job — Prometheus can't reach an exporter/target. Catches exporter-down cases metric-specific alerts miss (e.g. PostgresDown keys off `pg_up`, which is ABSENT when the postgres_exporter is down).

## First look
```
# {{ $labels.job }} / {{ $labels.instance }} identify the dead target
${COMMONS_HOST} "curl -s http://127.0.0.1:9099/api/v1/targets | python3 -c 'import sys,json;[print(t[\"labels\"][\"job\"],t[\"health\"],t.get(\"lastError\",\"\")) for t in json.load(sys.stdin)[\"data\"][\"activeTargets\"]]'"
```
Per-job services: `portal`→commons-api(:5000), `postgres`→prometheus-postgres-exporter(:9187), `nginx`→prometheus-nginx-exporter(:9113; args in /etc/conf.d/prometheus-nginx-exporter), `node`→prometheus-node-exporter(:9100), `alertmanager`→(:9093).

## Fix
`sudo systemctl status <exporter>` then `restart`. Confirm the target returns to `up`.

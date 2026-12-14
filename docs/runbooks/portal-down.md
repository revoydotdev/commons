# Runbook: PortalDown

## Symptom

`portal_up` is absent or 0 for ≥ 2 minutes. Prometheus can't scrape `/metrics`, which usually means `plinth-api` is crashed, hung, or has fallen out of systemd.

## First look

```
${PLINTH_HOST} "sudo systemctl status plinth-api.service --no-pager | head -20"
${PLINTH_HOST} "sudo tail -n 100 /var/www/${ORG_DOMAIN}/server/logs/error.log"
${PLINTH_HOST} "sudo journalctl -u plinth-api.service -n 80 --no-pager"
```

## Common causes

1. **Import-time crash on a fresh deploy** — journalctl will show `SyntaxError` or `Cannot find module` repeated in a crash-loop. Check the last deploy, roll back via `ln -sfn` of the previous `server-builds/YYYY-MM-DD*/server` to `/var/www/.../server`.
2. **OOM kill** (`status=9/KILL`, `memory peak` near `MemoryMax=1024M`). Check for a memory leak or increase `MemoryMax` in the unit.
3. **Postgres down** — portal startup waits on the DB. Triage with the PostgresDown runbook first.

## Rollback

```
${PLINTH_HOST} "ls -1t /var/www/${ORG_DOMAIN}/server-builds | head -3"
${PLINTH_HOST} "sudo ln -sfn /var/www/${ORG_DOMAIN}/server-builds/<previous>/server /var/www/${ORG_DOMAIN}/server && sudo systemctl restart plinth-api.service"
```

Wait 30 s, confirm `portal_up` comes back in Grafana / `curl https://${ORG_DOMAIN}/healthz`.

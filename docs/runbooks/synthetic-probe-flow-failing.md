# Runbook: SyntheticProbeFlowFailing

## Symptom
`synthetic_probe_success{flow!="member_directory"} == 0` for 3m or more. The flows are `login`, `healthz` and `sso_keepalive`; `member_directory` has its own alert (see `member-cards-probe-failing.md`). The `flow` label in the alert says which one is red.

## First look
```
${COMMONS_HOST} "sudo journalctl -u commons-synthetic-probe -n 60 --no-pager -o cat | grep -E 'FAIL|error'"
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/api/healthz | python3 -m json.tool"
${COMMONS_HOST} "sudo tail -n 100 /var/www/${ORG_DOMAIN}/server/logs/error.log"
```

## By flow
| Flow | What it exercises | Usual cause |
|---|---|---|
| `healthz` | `/api/healthz` deep probe (Postgres + NocoDB) | A subsystem is degraded. Read the per-subsystem breakdown; see `nocodb-high-error-rate.md` or `postgres-down.md`. A stuck 503 with NocoDB healthy after a boot is the NocoDB lifetime-error-rate race: `sudo systemctl restart commons-api commons-job-worker`. |
| `login` | Portal login (lldap / Authelia / portal JWT) | lldap or Authelia down, or the probe account's password changed. `systemctl status lldap authelia`. |
| `sso_keepalive` | Refresh-token + Authelia session | Authelia session store (redis db 2) down, or `session.remember_me` and `REFRESH_TOKEN_TTL` disagree (see the Authelia notes). |

## Probe itself broken
If every flow is red at once and the journal shows a connection or auth error from the probe rather than from the portal, the probe credentials or `server/.env.production` changed. A missing metric rather than a zero is `synthetic-probe-stale.md`.

## Fix
Fix the underlying subsystem, then confirm: `${COMMONS_HOST} "curl -s http://127.0.0.1:5000/metrics | grep synthetic_probe_success"` shows 1 for every flow after the next 2-minute run (`sudo systemctl start commons-synthetic-probe.service` to force it).

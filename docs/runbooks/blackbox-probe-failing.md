# Runbook: BlackboxProbeFailing

## Symptom
`probe_success == 0` for ≥ 3m — a blackbox HTTP/TCP probe target is failing (homepage, /auth, /cloud/login, or /api/healthz).

## First look
```
${PLINTH_HOST} "curl -s -o /dev/null -w '%{http_code}\n' https://${ORG_DOMAIN}/"
${PLINTH_HOST} "curl -s https://${ORG_DOMAIN}/api/healthz | python3 -m json.tool"
${PLINTH_HOST} "sudo systemctl status nginx --no-pager | head"
```
Check the `instance` label to see which target.

## Common causes
1. **nginx down/misconfig** — `sudo nginx -t && sudo systemctl reload nginx`.
2. **Backend degraded** — if the /api/healthz probe fails, triage with PortalDown / dependency checks.
3. **TLS expiry** — see CertExpiring.

## Fix
Restore the failing endpoint; confirm `probe_success` returns to 1.

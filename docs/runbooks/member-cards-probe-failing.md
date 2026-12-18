# Runbook: MemberCardsProbeFailing

## Symptom
`synthetic_probe_success{flow="member_directory"} == 0` for ≥ 3m — the member-directory synthetic probe is red.

## First look
```
${COMMONS_HOST} "sudo journalctl -u commons-synthetic-probe -n 60 --no-pager"
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/api/healthz | python3 -m json.tool"
${COMMONS_HOST} "sudo tail -n 100 /var/www/${ORG_DOMAIN}/server/logs/error.log | grep -i member-cards"
```

## Common causes
1. **NocoDB where-clause / 422** — directory search 422s (v2/v3 syntax). The error body now shows `ERR_INVALID_FILTER`; check `memberCard.clean.controller.js` where-clause joiners (`~and`/`~or`).
2. **NocoDB down/unreachable** — see NocoDBIntegrationRedirect + healthz `checks.nocodb`.
3. **Probe itself broken** — if it hasn't run at all, see SyntheticProbeStale.

## Fix
Resolve the underlying member-cards error, then confirm the next probe run flips `synthetic_probe_success` back to 1 (Grafana or `curl /metrics | grep synthetic_probe_success`).

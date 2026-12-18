# Runbook: CertExpiringSoon

## Symptom
A TLS cert expires in **< 7 days** (`probe_ssl_earliest_cert_expiry - time() < 7*86400`). CRITICAL: at this range, certbot auto-renew (which runs ~30 days out) is almost certainly broken.

## Action
This is the urgent escalation of [CertExpiring](./cert-expiring.md) — follow that runbook immediately:
```
${COMMONS_HOST} "sudo certbot renew --dry-run"   # find why renewal fails
${COMMONS_HOST} "sudo certbot renew && sudo systemctl reload nginx"
```
Most common: the certbot-renew timer is disabled/failing, or the HTTP-01 challenge path (`/.well-known/acme-challenge`) is blocked by an nginx change. Confirm the new `notAfter` date; alert clears on the next blackbox probe.

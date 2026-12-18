# Runbook: CertExpiring

## Symptom
`probe_ssl_earliest_cert_expiry - time() < 14 * 86400` — a TLS cert for a probed endpoint expires in < 14 days.

## First look
```
${COMMONS_HOST} "sudo certbot certificates 2>/dev/null"
${COMMONS_HOST} "echo | openssl s_client -servername ${ORG_DOMAIN} -connect ${ORG_DOMAIN}:443 2>/dev/null | openssl x509 -noout -dates"
${COMMONS_HOST} "systemctl list-timers certbot* --no-pager"
```

## Common causes
1. **Auto-renew timer disabled/failed** — `systemctl status certbot-renew.timer`; run `sudo certbot renew --dry-run`.
2. **HTTP-01 challenge blocked** — nginx/firewall change broke `/.well-known/acme-challenge`.

## Fix
`sudo certbot renew && sudo systemctl reload nginx`. Confirm the new `notAfter` date and that the alert clears on the next probe.

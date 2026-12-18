# Runbook: NocoDBIntegrationRedirect

## Symptom

Portal → NocoDB requests are being redirected (3xx). This is the classic member-directory outage: the portal tries to reach NocoDB via the public gateway and gets bounced to Authelia instead of getting JSON.

## First look

```
${COMMONS_HOST} "sudo grep NOCODB_BASE_URL /var/www/${ORG_DOMAIN}/server/.env.production"
```

Expected: `NOCODB_BASE_URL=http://127.0.0.1:8080`
Bad: anything starting with `https://` or pointing at the public domain.

Also:
```
${COMMONS_HOST} "curl -sI -H 'xc-token: <token>' 'http://127.0.0.1:8080/api/v2/meta/bases' | head -3"
```

Expected: `HTTP/1.1 200 OK`.

## Fix

1. Set `NOCODB_BASE_URL=http://127.0.0.1:8080` in `.env.production`
2. `${COMMONS_HOST} "sudo systemctl restart commons-api.service"`
3. Watch `nocodb_request_errors_total{error_class="redirect"}` in Grafana — should flatline.

## Root cause

nginx `^~ /nocodb/` is gated by Authelia forward-auth (see `/etc/nginx/sites-enabled/${ORG_DOMAIN}.conf`). Internal services must bypass the gateway via loopback. See the repository's unified auth model notes.

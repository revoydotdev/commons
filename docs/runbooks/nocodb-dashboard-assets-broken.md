# Runbook: NocoDBDashboardAssetsBroken / NocoDBAssetCheckStale

## Symptom
- `NocoDBDashboardAssetsBroken`: `commons_nocodb_dashboard_asset_ok == 0` for 10m. The dashboard HTML no longer references a fetchable `/nocodb/dashboard/_nuxt/` asset, so members get a white page after login.
- `NocoDBAssetCheckStale`: the probe has not written metrics for 30m, so the white-page failure class is unmonitored.

## First look
```
${COMMONS_HOST} "sudo journalctl -u commons-nocodb-asset-check -n 20 --no-pager -o cat"
${COMMONS_HOST} "cat /var/lib/node_exporter/textfile_collector/commons_nocodb_assets.prom"
${COMMONS_HOST} "curl -s -H 'Cookie: nc_xc_auth=x' https://${ORG_DOMAIN}/nocodb/dashboard/ | grep -o 'href=\"/nocodb/dashboard/_nuxt/[^\"]*\"' | head -3"
```
Then fetch the first href with `curl -I` and see the status code.

## Causes
1. nginx `sub_filter` rewrites no longer match the current NocoDB image's asset URL style (new image after `nocodb-rebuild`; that timer is disabled on purpose). Compare the live vhost with `docs/infra/nginx/${ORG_DOMAIN}.conf`; install with `./deploy.sh --nginx-only`.
2. NocoDB container down or restarting: `systemctl status nocodb`, `docker ps`.
3. The SPA resolves a wrong workspace id (`/nocodb/` with no workspace): see the NocoDB gotchas in the repository operations notes; `safeNocodbNext()` in the SSO bridge handles it.

## Stale only
`systemctl status commons-nocodb-asset-check.timer commons-nocodb-asset-check.service`. A timer that is not active: `sudo systemctl enable --now commons-nocodb-asset-check.timer`. Force a run with `sudo systemctl start commons-nocodb-asset-check.service`.

## Rollback
If a NocoDB image change caused it, roll back only if no migrations ran (check `xc_knex_migrationsv0`; the rollback is a one-way door otherwise).

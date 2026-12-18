# Listserv reconcile (ListservReconcileStale)

NocoDB Membership is the roll of record. `server/services/listservReconcile.service.ts`
keeps `listserv_subscribers` in step with it every day at 04:20 America/New_York
(node-cron inside `commons-api`):

| Action | What it does |
|---|---|
| move | a subscription on an address NocoDB lists under "Old email address" moves to the member's current address(es) |
| subscribe | every current address of an `Active` member is on the list (`source='nocodb_active'`) |
| optout | members marked `Unsubscribed` or `Deceased` stop receiving mail |

It never re-activates a row. An opt-out, bounce or complaint recorded on the list
outranks NocoDB.

Portal email changes move the subscription immediately
(`memberEmail.changeMemberEmail` → `moveListservSubscription`). The nightly run
catches everything edited directly in NocoDB.

## Alert fired

`listserv_reconcile_last_success_timestamp_seconds` has not advanced for 26h while
the process has been up for longer than that.

1. `sudo journalctl -u commons-api --since -2d | grep listserv-reconcile`. Failures
   log at error level. Successes log at info, which does not reach journald.
2. Run it by hand, dry run first:

   ```bash
   ${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && sudo -u http env NODE_ENV=production node --input-type=module -e \"await import('./config/environment.js'); const m = await import('./services/listservReconcile.service.js'); console.log(await m.reconcileListserv()); process.exit(0)\""
   ```

   Pass `{apply:true}` to write. A hand run does not move the gauge, because that
   lives in the API process, so the alert clears on the next nightly run.
3. The usual cause is `NOCODB_DATABASE_URL` being missing from or wrong in
   `server/.env.production`.

## Wider audit

`server/scripts/emailDriftCensus.mjs` (dry run by default) compares the portal,
lldap, NocoDB, the list and a Google Group CSV export. `--apply-identity` changes
portal **login** addresses. It does so only when the member's NocoDB row lists
exactly one current address. Multi-address legacy rows have no provenance and
are handled case by case. `server/scripts/nocodbMemberHygiene.mjs` reports
Membership data-quality problems.

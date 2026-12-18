# Runbook: NocoDBRecordWriteRejected

**Fires when:** NocoDB refused 3 or more record writes (`POST`/`PATCH`/`PUT`) in the last hour with a 4xx.

**Why this alert exists:** `NocoDBHighErrorRate` is a ratio (>5% of all NocoDB traffic) and reads
vastly outnumber writes. A burst of failed signups carrying file attachments (422 Invalid attachment
reference) was recorded by the error counter, yet the ratio alert never came close to firing because
writes are rare. Writes are rare and each one is a real person completing a real action, so they
are alerted absolutely.

## Triage

1. **Get the upstream message.** The 4xx body is what actually tells you the cause:

   ```bash
   ${COMMONS_HOST} "tail -50 /var/www/${ORG_DOMAIN}/server/logs/error.log" | grep -o '\"msg\":\"[^\"]*\"'
   ```

   The portal also logs `upstreamMessage` and `rejectedFields` on every
   rejection, and returns them to the client — so the member's error message names the field too.

2. **Check whether NocoDB was upgraded recently.** This is the most common cause: the weekly
   `nocodb-rebuild.timer` pulls the latest tagged release, and NocoDB has tightened write validation
   more than once (for example strict unknown-field rejection and attachment-reference validation).

   ```bash
   ${COMMONS_HOST} "journalctl -u nocodb-rebuild.service --no-pager | tail -30"
   ${COMMONS_HOST} "sudo docker images | grep nocodb"
   ```

3. **Prefer adapting our payload to rolling NocoDB back.** Both attachment outages were fixed in
   our code. A rollback is often a one-way door: a release that ran migrations leaves the older
   image refusing to boot ("The migration directory is corrupt"). Before planning one, compare the
   target image against **`xc_knex_migrationsv0`** (not `v2`), and stop and ask:

   ```bash
   ${COMMONS_HOST} "sudo -u postgres psql -d nocodb -c 'SELECT name, migration_time FROM xc_knex_migrationsv0 ORDER BY id DESC LIMIT 10'"
   ```

   `nocodb-local:previous` is not necessarily the image that ran before the last change. Check
   `sudo docker images | grep nocodb` and the deploy log before tagging anything.

4. **Reproduce with the smoke test.** It writes a real attachment three ways (raw upload response,
   the portal's new-upload path, and the portal's keep-existing-file edit path) and reports which
   one NocoDB refuses:

   ```bash
   ${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && sudo -u http env NODE_ENV=production node scripts/nocodbAttachmentSmokeTest.mjs"
   ```

   If `contract` passes and `ours/new` or `ours/kept` fails, NocoDB changed what it accepts and our
   shape has to follow. Read the validator in the running release: the server bundle is obfuscated,
   so fetch the source for the tag from GitHub (`packages/nocodb/src/helpers/attachmentHelpers.ts`,
   `db/BaseModelSqlv2.ts` → `insertAttachmentFileReference`).

## Known causes

| Upstream `msg` | Cause | Fix |
|---|---|---|
| `Invalid attachment reference` (older attachments) | An attachment cell was written without the `signedPath` that `/api/v2/storage/upload` issues. | Every attachment must be registered via NocoDB storage and its response passed through intact — see `server/utils/nocodbAttachment.ts`. Never hand-build an attachment object. |
| `Invalid attachment reference` (newer NocoDB releases) | A **new** attachment carried a `url` on NocoDB's own host (`NC_PUBLIC_URL`). NocoDB checks both `path` and `url` against `nc_file_references` by exact string; uploads register only the `path`, so the display url never matches. A **kept** attachment (has an `id`) is re-checked whenever its `url`/`path` differs from what is stored. | `forNocoDBAttachmentWrite()` (applied in `sanitizeForNocoDB`) drops `url` from new storage attachments and leaves kept ones byte-for-byte alone. Never add or rewrite a `url` on a kept attachment. `signedPath` is not required; the upload's `path` is what proves ownership. |
| `Field '<X>' not found` | The form sends a column the table no longer has. | Reconcile `server/utils/fieldMappings.js` with the live schema. |
| `Invalid option '<v>' for field '<X>'` | A select column's options changed under the form. | Re-sync the form's option list from NocoDB. |

## Verifying a fix

Do not trust a green unit test — the failure class this alert covers only reproduces against real
NocoDB. Run the smoke test above; every full `./deploy.sh` and every NocoDB image swap through
`./deploy.sh --nocodb-search-ui-only` now runs it too (the deploy exits non-zero; the image swap
restores the previous image). For the full member flow, the lifecycle harness's steps 6–8 upload a
file, persist it to a member card, and read it back:

```bash
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && sudo -u http env NODE_ENV=production node scripts/memberLifecycleTest.mjs"
```

## Recovering stranded signups

Every `/become-member` submission is staged in `membership_submissions` before the NocoDB write.
Rejected ones retry 8 times and park as `failed` (alert `MembershipSubmissionsStuck`). After the fix
is deployed:

1. Snapshot the rows to `/home/operator/backups/` (JSON, `payload` + `attachments` included).
2. `node scripts/replaySubmissions.mjs --list`, then `--id <uuid>` per row.
3. The files usually do not need re-uploading. The upload's `nc_file_references` row (owner = the
   API token's user, `base_id` NULL) is what proves ownership, and the expired `signedPath` is
   ignored. Confirm the file still serves (`curl -o /dev/null -w '%{http_code}' <public url>`).
4. **A replay creates only the NocoDB Membership row.** The live submit path also creates the
   portal account (from a password that is never stored), sends the activation email, provisions
   lldap and, if the member opted in, creates a member card (the opt-in is not stored either). A
   replayed member has none of these and must be told to create a portal account at
   `/portal-signup`, which claims their membership. Decide who contacts them; the replay sends
   nothing.

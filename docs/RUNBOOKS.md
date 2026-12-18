# Commons operator runbooks

Neutral procedures for the four operational incidents covered by the bundled
Prometheus alerts in `deploy/monitoring/alerts.yml`. Replace `<org-domain>`
and any placeholder paths with your deployment values. Never paste secrets,
tokens, cookies or member data into tickets, chat or logs; use the redacted
identifiers exposed by the operator endpoints.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Dead-letter jobs

**Alert:** `CommonsDeadLetterJobs` — `sum(commons_jobs_dead_letters) > 0` for 5m.
Related: `CommonsJobWorkerStale` — `time() -
max by (worker) (commons_job_worker_last_seen_timestamp_seconds) > 300`.

**Impact:** retryable background work (provisioning fan-out, plugin
reconciliation, mail processing) has permanently exhausted its attempts and
will not retry without operator action. Stale workers also stop all queue
progress once leases expire.

### Triage

1. Confirm scope: query `GET /api/ops/summary` from an authenticated operator
   session or loopback, and read `deadLetters()` / `listJobs({ status: 'dead'
   })` through the supported operator path. Note job `id`, `type`, `attempts`,
   `maxAttempts`, `error`, `createdAt`/`deadAt`, and a redacted summary of the
   payload.
2. Correlate with structured logs by job id and worker id, and check the
   affected plugin's `GET /api/plugins/<id>/status`. Never log full payloads if
   they may contain personal data or credentials.
3. If the alert is `CommonsJobWorkerStale` instead, check `systemctl status
   commons-worker`, `journalctl -u commons-worker`, clocks, `/etc/commons/commons.env`
   permissions, and queue connectivity. An expired lease consumes an attempt:
   a worker that keeps dying mid-job will eventually dead-letter its work.

### Classify and resolve

- **Transient upstream failure** (timeout, connection error, 429/5xx): wait for
  the upstream to recover, verify plugin health is `ok`, then replay the job
  through the supported enqueue/replay path. Keep the same logical
  `idempotencyKey` when the handler is idempotent; otherwise use a corrected
  key and verify no duplicate side effect.
- **Configuration or credential failure**: fix the plugin env/config, restart
  the affected unit, confirm `GET /api/healthz` returns `200`/`ok`, then
  replay.
- **Permanent payload error**: do not replay the same poison payload. Fix the
  underlying record through the audited command/module path (for example
  re-apply or correct a membership application), then enqueue corrected work.
- **Code defect**: leave the job dead-lettered for diagnosis; deploy a fix with
  a test reproducing the failure, then replay. Poison jobs must not be
  deleted directly from storage.

### Verify

- Dead-letter count returns to zero (`commons_jobs_dead_letters == 0`) and a
  replayed job reaches `completed`.
- `GET /api/ops/summary` shows no stuck pending/leased backlog, worker
  heartbeat timestamps advance, and `CommonsDeadLetterJobs` resolves after its
  `for` window.
- Record what was done and why; preserve the dead job's error for post-incident
  review.

## Collective-parity drift

**Alert:** `CommonsPluginDriftDetected` — `sum by (plugin)
(commons_plugin_drift_items) > 0` for 10m. Related: `CommonsHealthDownOrUnknown`.

**Meaning:** the collective's desired membership, silos, groups or capability
access no longer matches what a plugin observes upstream. A `DriftReport` has
`inSync: false` whenever drift is present or reconciliation could not
establish state; `unknown`/`down` is never treated as clean.

### Triage

1. Run read-only reconciliation via `GET /api/ops/reconcile` and inspect each
   plugin's status with `GET /api/plugins/<id>/status`. Do not make manual
   upstream edits first — doing so hides the source of drift.
2. Break down items by `kind`:
   - `missing` — desired group/account/access absent upstream.
   - `extra` — upstream group/account/access Commons does not expect.
   - `mismatched` — role, membership or attributes differ.
   - `unmanaged` — outside Commons's management scope; informational, not
     repairable.
3. Compare expected state (identity `listMembers()`, group/policy config,
   desired silos) with actual upstream administration views read-only. Check
   for recent membership changes, failed provisioning jobs (see dead-letter
   runbook), upstream restores, or manual admin edits.

### Resolve

1. **Repairable drift** (`repairable: true`): invoke plugin `repair` with the
   drift report through the ops operator path. Review the `RepairReport`:
   `repaired` ids and any `failed` entries with reasons. Repair only touches
   repairable items and is idempotent; retry failed items after correcting the
   cause.
2. **Desired state is wrong:** fix the source of truth through the audited
   membership/command path (approve/apply/access change), never by editing
   upstream databases. Then reconcile; the drift should disappear.
3. **Unmanaged or non-repairable items:** investigate ownership before any
   deletion. Never bulk-delete upstream accounts, groups or data. Record the
   item and, if it is legitimately outside Commons scope, leave it unmanaged or
   update management policy/config through review.
4. **Upstream unreachable** (`down`/`unknown`): fix connectivity/credentials
   first; drift cannot be assessed from missing data.

### Verify

- Re-run reconciliation and confirm every plugin reports `inSync: true`,
  `status: 'ok'`, and no actionable items.
- `commons_plugin_drift_items{plugin}` returns to `0` and health returns to
  `ok`; the alert clears after its `for` window.
- If repair unexpectedly removed access, pause further repair, restore the
  affected membership from the audited record/backup, and re-run reconciliation
  after identifying the desired-state error.

## NocoDB SSO binding failures

**Symptoms:** members loop between login and NocoDB, see an access-denied page,
or nginx `/verify` rejects the NocoDB session cookie (`commons_nc_sub`).

**How the bridge works:** nginx forward-auth sends verified `Remote-Email`,
`Remote-User` and `Remote-Groups` to the SSO bridge. The bridge canonicalizes
the email, derives a deterministic NocoDB password with
`NOCODB_SSO_SHARED_SECRET`, signs in or provisions the user, and sets NocoDB's
auth cookie plus a binding cookie `commons_nc_sub = HMAC(secret, canonical
email)`. On each request `/verify` compares that binding with the currently
authenticated identity.

### Triage (in order)

1. **Forward-auth headers and clock:** confirm Authelia authorizes the request
   and nginx forwards fresh `Remote-*` headers (client-supplied headers must be
   overwritten). Verify the bridge vhost uses the internal auth subrequest and
   that clocks on the proxy, Authelia and bridge are synchronized; a redirect
   loop with no binding failure usually points at auth/session expiry or a
   wrong `AUTHELIA_AUTHZ_URL`/`PORTAL_URL`.
2. **Shared secret consistency:** confirm `NOCODB_SSO_SHARED_SECRET` is
   identical on every bridge replica and unchanged since cookies/users were
   created. A mismatch across replicas or a half-rotated secret invalidates
   derived passwords and binding tags. For planned rotation, update and restart
   all replicas together, then have affected users sign out/clear `commons_nc_sub`
   and `nc_xc_auth` cookies and re-enter through the portal. Ensure
   `NOCODB_API_TOKEN`, `NOCODB_BASE_ID` and `NOCODB_DATABASE_URL` are valid so
   the bridge's reset/invite path can re-establish accounts; prefer a planned
   rotation over emergency rotation.
3. **Cookie and origin settings:** verify `ORG_DOMAIN`, `COOKIE_DOMAIN`
   (`.<org-domain>`), `COOKIE_SECURE=true`, `PORTAL_URL`,
   `NOCODB_AUTHZ_ORIGINAL_URL` and the public scheme/host match the actual
   deployment. A cookie scoped to the wrong domain, or `Secure` over plain
   HTTP, is silently dropped by the browser. Check browser cookie presence
   only, never copy cookie values into reports.
4. **Identity canonicalization:** compare the member's Authelia/lldap email
   with the NocoDB user email. Case/whitespace/alias changes alter the
   canonical email and therefore the binding tag and derived password. Correct
   the directory record through the audited identity path, or let the bridge
   re-provision/reset the upstream account; do not hand-edit NocoDB database
   user tables.
5. **Upstream provisioning/access:** check bridge `/healthz` and logs
   (redacted) for sign-in vs invite failures, missing NocoDB user, disabled
   user, invalid admin token, or database connectivity. Confirm the member has
   the required capability/group and that `NOCODB_WORKSPACE_ID` and role mapping
   match policy. An access-denied page for a member without capability is
   expected policy, not a binding failure; fix access via membership/group
   change rather than by editing upstream roles manually.
6. **Stale session after identity change:** revoke/expire the NocoDB session and
   clear the binding cookie for the affected member, then retry through the
   portal. Confirm `/verify` returns success and a new binding cookie is set.

### Verify and safety

- The member reaches NocoDB through the portal without a redirect loop; bridge
  `/healthz` is healthy and `/verify` accepts the binding.
- No secrets, tokens, derived passwords or cookie values appear in logs or
  incident notes. If a secret is suspected compromised, rotate all bridge
  secrets and `NOCODB_SSO_SHARED_SECRET` together and force re-binding for
  affected members.

## Nextcloud upgrade guards

**Trigger:** planned Nextcloud upgrade, or post-upgrade health/drift alerts.
The Nextcloud plugin exposes `versionPins` and `checkUpgradeGuard(targetVersion)`.

### Preflight (before any upgrade)

1. Back up the Nextcloud database, configuration, custom apps and data snapshot
   (or storage snapshot); verify the restore procedure is runnable. Back up
   `/etc/commons/commons.env` to the secret store.
2. Confirm the installed Nextcloud version and the ProjectHub app's supported
   range against the plugin's `versionPins`. Run
   `checkUpgradeGuard(targetVersion)` through the plugin/ops path; it returns
   `{ allowed, reason }`. If it returns `allowed: false` (including for an
   invalid or unparseable target), **stop**: do not run `occ upgrade`, do not
   change containers/packages to an unsupported target, and do not edit
   Nextcloud's `version.php` or any pin at runtime.
3. Test the target version in staging with the plugin test suite and
   ProjectHub. Update `versionPins` and the bundled app compatibility only
   through reviewed code changes with passing tests; then re-run the guard.
4. Pause reconciliation/worker activity that could mutate upstream state during
   the maintenance window, and enable Nextcloud maintenance mode through the
   supported admin command.

### Upgrade (only when the guard allows it)

1. Deploy the target Nextcloud package/container pinned by the manifest and
   run the supported upgrade once (for example `occ upgrade`). Keep LDAP/OIDC
   settings and plugin config unchanged.
2. Watch for app compatibility errors; incompatible bundled apps must be
   updated or disabled before completing the upgrade. Preserve ProjectHub and
   its config.
3. Restart Commons API and worker, exit maintenance mode, and resume
   reconciliation.

### Post-upgrade verification

- `GET /api/healthz` reports `ok`; `CommonsHealthDownOrUnknown` clears and each
  plugin health report is `ok`/`degraded` with no `down`/`unknown` probes.
- Run reconciliation and confirm `inSync: true` with zero actionable drift; if
  drift appears, follow the collective-parity runbook and repair only
  repairable items.
- Verify ProjectHub loads for members and group workspaces resolve, SSO and
  LDAP login work, and background jobs complete without new dead letters.
- Check `versionPins` and `checkUpgradeGuard` for the next planned upgrade;
  record the versions and verification results.

### Rollback

If the upgrade fails or produces blocking errors: keep maintenance mode,
restore the database and configuration/app snapshot (or storage snapshot),
redeploy the previous pinned Nextcloud version, restore the previous plugin
environment if changed, then start Nextcloud, API and worker. Verify health,
reconciliation and ProjectHub before exiting maintenance mode. A guard block
is a stop signal, not an obstacle to work around.

# Runbook — signup and email silent failures

**Alerts** (`docs/infra/monitoring/prometheus/rules/commons-errors.yml`):
`SignupStepFailingCritical` (critical), `SignupStepFailing`, `LdapProvisioningBacklog`,
`MetricsDbProbeFailing`, `EmailSendFailures`, `MemberSyncFailures` (warning)
**Metric source:** portal `/metrics` (`signup_step_failures_total{flow,step}`,
`portal_users_ldap_unprovisioned{window="14d"}`, `metrics_db_probe_ok{probe}`,
`emails_sent_total{status}`, `member_sync_failures_total`); `/api/healthz`
`dependencies.jobWorker` (informational).

## Why this exists

Signup is a chain of best-effort steps after the NocoDB Membership row is written:
portal account, activation email, lldap provisioning, User ID sync, member card.
Each is swallowed with a log line, and the member is told "submitted successfully".
A member stuck half-provisioned (no lldap identity, no activation mail) was
invisible. These alerts make the half-states countable.

## What each alert means

| Alert | Meaning | Severity reasoning |
|---|---|---|
| `SignupStepFailingCritical` (`portal_account`, `activation_email`) | The member has no portal account, or one they can never activate. | Critical: the member cannot get in at all. |
| `SignupStepFailing` (`lldap_provision`, `user_id_sync`, `member_card`) | Member has no SSO identity yet / is not linked to the directory / has no card. | Warning: lldap is healed by the lazy upgrade on first portal login (and a burst is the symptom of lldap being down); the rest are recoverable by re-sync. |
| `LdapProvisioningBacklog` | Users created in the last 14 days with `auth_source <> 'ldap'`. Lazy-upgrade on first login heals some; the rest have no Nextcloud/NocoDB SSO. | Warning, 1h hold. |
| `MetricsDbProbeFailing` | A scrape-time DB read failed, so `membership_submission_queue_depth` or the backlog gauge is frozen at its last value. Grey is not green: do not trust `MembershipSubmissionsStuck` while this fires. | Warning. |
| `EmailSendFailures` | More than 2 failed sends in 30m (a single blip does not fire). | Warning. |
| `MemberSyncFailures` | A member row failed to upsert into `member_directory_cache`. | Warning. |

Flows: `membership` (/become-member), `direct_signup`, `invitation`, `portal_signup`.

## Diagnose (read-only)

Which step, which flow, how often:

```bash
${COMMONS_HOST} "curl -s 127.0.0.1:5000/metrics | grep -E '^(signup_step_failures_total|portal_users_ldap_unprovisioned|metrics_db_probe_ok)' | grep -v ' 0$'"
```

(Use the portal's actual loopback port if it is not 5000.) Log lines, error level,
masked emails (`ab***@`):

```bash
${COMMONS_HOST} "sudo journalctl -u commons-api --since '2 hours ago' | grep -E 'lldap provisioning|LDAP provisioning|activation email failed|Portal account creation failed|member card|Failed to sync User ID|Member sync after'"
```

Counts only, never row dumps:

```bash
${COMMONS_HOST} "psql 'postgresql://commons@127.0.0.1:5432/commons_portal?sslmode=disable' \
  -c \"SELECT date_trunc('day', created_at) AS day, count(*) FROM users
       WHERE created_at > now() - interval '14 days' AND auth_source <> 'ldap'
       GROUP BY 1 ORDER BY 1\""
```

Then check the dependency: `ldapsearch`/`systemctl status lldap`, Authelia, and
`/api/healthz` `dependencies.lldap`. A burst of `lldap_provision` failures with
lldap down is the usual cause; after it recovers the lazy upgrade heals users on
next login, but members who never log in stay unprovisioned.

Email: `journalctl -u commons-api | grep -i 'email'`, Mailgun status/credentials,
`/api/healthz` `dependencies.email`. `emails_sent_total` only counts sends from
`commons-api`; emails sent by `commons-job-worker` are not visible here.

Job worker (informational): `/api/healthz` `dependencies.jobWorker` reports
`oldestDueSeconds` and `staleRunning`; `ok:false` when a due job is older than
900s or a running job holds a lock older than 30 min.

`MetricsDbProbeFailing`: the `probe` label says which read failed; the warn line
is `[metrics] <probe> probe failed` in the journal. Usually Postgres or a missing
table/column after a deploy.

## Remediate

- lldap/provisioning gaps: Admin -> Operations (superadmin console), e.g.
  `bulk_permissions` for the affected members, which provisions the lldap user and
  groups. Never write a per-person script.
- Missing activation email: resend from Admin -> Operations / the member's
  account page; confirm the Mailgun key and `dependencies.email.mode` is not `stub`.
- User ID sync / member card: re-run the sync from the admin console, or ask the
  member to submit the card form.
- Fix the dependency first (lldap, Mailgun, NocoDB), then confirm the counter stops
  increasing and `portal_users_ldap_unprovisioned` falls.
- Counters reset on restart; the alert clears 30 min after the last failure.

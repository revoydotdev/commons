# Runbook: project notifications (member daily digest)

**Alerts:** `MemberDigestSchedulerStale`, `MemberDigestNoRecentSuccess`,
`MemberDigestNeverSucceeded`, `MemberDigestDeadLettered`
(group `commons-member-digest` in `docs/infra/monitoring/prometheus/rules/commons.yml`).
**Spec:** `docs/plans/project-notifications-spec.md` section 4. The first half of this file is
slice 1 (the digest); "Message Board email and reply by email" at the end covers slices 2 and 3
(alerts `BoardMailPollerStale`, `BoardMailPollFailing`, `BoardMailCircuitOpen`, `BoardMailDeadLettered`,
`BoardReplyNextcloudUnavailable`, group `commons-board-mail`).

## What sends what

One email a day, 07:00 America/New_York, from `digest@`, summarising board posts,
comments, mentions, Deck and calendar changes in the member's projects. Nothing else
in slice 1 sends mail; Nextcloud's own mail is locked down separately (spec section 3).

Flow: `commons-api` cron `5 * * * *` (NY time) -> `POST .../internal/notify/digest/recipients`
-> one durable job `member.digest {uid, date}` per recipient -> `commons-job-worker` calls
`.../internal/notify/digest/collect`, renders, sends through the Mailgun HTTP API (tag
`commons-digest`) and records the row in `pn_digest_sends`. Replies to `digest@` and `board@` are
dropped by the inbound webhook.

## Switches

| Where | Name | Meaning |
|---|---|---|
| portal `server/.env.production` | `MEMBER_DIGEST_MODE` | `off` (default, also when unset), `dryrun` (writes files, sends nothing), `pilot` (only `MEMBER_DIGEST_PILOT_UIDS`), `on` |
| portal | `MEMBER_DIGEST_PILOT_UIDS` | comma separated lldap uids |
| portal | `MEMBER_DIGEST_DRYRUN_DIR`, `MEMBER_DIGEST_MAX_PER_RUN`, `MEMBER_DIGEST_HOUR`, `MEMBER_DIGEST_FROM` | optional; defaults in `memberDigest.service.ts` |
| Nextcloud | app config `projecthub email_mode` | unset or `off` makes every internal call answer 503 |

After any env change restart **both** `commons-api` and `commons-job-worker`
(the worker loads the env at its own boot). Pause everything: set `MEMBER_DIGEST_MODE=off`
and restart both; or set `email_mode` to `off` in Nextcloud (jobs then finish as `skipped`).

## First-time setup (names only; generate values on the host, never commit them)

1. Generate two random secrets of at least 32 characters: one for `PROJECTHUB_NOTIFY_SECRET`,
   one for `PN_UNSUB_SECRET`.
2. Nextcloud: `occ config:app:set projecthub notify_secret --sensitive --value <PROJECTHUB_NOTIFY_SECRET>`
   (run as the `nextcloud` user). The portal value and this one must be identical.
3. Portal `server/.env.production`: add `PROJECTHUB_NOTIFY_SECRET`, `PN_UNSUB_SECRET`,
   `MEMBER_DIGEST_MODE=dryrun`, `MEMBER_DIGEST_PILOT_UIDS=<uids>`. Optional:
   `PN_PUBLIC_BASE_URL` (apex, default `https://${ORG_DOMAIN}`),
   `PROJECTHUB_INTERNAL_URL`, `PROJECTHUB_INTERNAL_HOST`. Never use a `www` URL.
4. Create the dry-run directory writable by the `http` user (default `/var/lib/commons-digest/dryrun`).
5. Apply the project-notifications digest migration under `server/migrations/` (creates `pn_digest_sends`).
6. Install the nginx config with `./deploy.sh --nginx-only` (adds the loopback-only rule and
   the port 80 loopback pass-through).
7. Nextcloud: `occ config:app:set projecthub email_mode --value digest`.
8. Check the API (below), restart `commons-api` and `commons-job-worker`, read the dry-run files,
   then move to `pilot`, then `on`.
9. Mailgun: add the existing event webhook for `complained` and `failed` if it is not already
   sending them (same endpoint as the listserv; the tag `commons-digest` routes them).

## Health check

```bash
# Unsigned: must answer 401 (or 503 when email_mode is off). A 301 means the port 80 rule is missing;
# a 404 means the loopback exception is not matching.
${COMMONS_HOST} "curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: ${ORG_DOMAIN}' http://127.0.0.1/cloud/index.php/apps/projecthub/internal/notify/health"
# From outside: must be 404
curl -s -o /dev/null -w '%{http_code}\n' https://${ORG_DOMAIN}/cloud/index.php/apps/projecthub/internal/notify/health
```

A signed `health` call from the portal side returns `{ok, mode, collectives, announcementCenter}`.

## Triage

**Scheduler stale.** `journalctl -u commons-api | grep -i member-digest`. The tick logs at
info only when it enqueues; a tick with mode `off` is silent. `member_digest_scheduler_last_run_timestamp_seconds`
on `/metrics` says when it last ran.

**Dead letter or no success.**

```bash
${COMMONS_HOST} "psql 'postgresql://commons@127.0.0.1:5432/commons_portal?sslmode=disable' -c \"SELECT id, status, attempts, left(last_error,160) FROM background_jobs WHERE job_type='member.digest' ORDER BY id DESC LIMIT 10\""
${COMMONS_HOST} "psql '...' -c \"SELECT outcome, count(*) FROM pn_digest_sends WHERE digest_date > current_date - 7 GROUP BY 1\""
```

Common causes: 401 `unauthorized` (secret differs between portal and Nextcloud, or the clock
is more than 120 s off), 503 `disabled` (`email_mode` off), 403 `forbidden` (the call did not
arrive from loopback, usually a proxy or a `www` URL), 301/302 (the call went to the redirecting
port 80 server: re-run `deploy.sh --nginx-only`), 503 `not_configured` (no `notify_secret` in
Nextcloud). Each call is single use: a replayed signature is refused, which is correct.

**Ledger outcomes.** `sent`, `dryrun`, `empty` (nothing new, no mail), `skipped` (mode off or
Nextcloud off), `pilot_skipped`, `muted` (global off), `disabled_user`, `bounced`,
`address_mismatch` (portal email differs from Nextcloud's; fix through Operations),
`failed` (Mailgun refused, retried), `unknown` (no answer from Mailgun or a crash after the ledger
commit). **Never resend an `unknown`**: look the message up in Mailgun by `mailgun_id` or time.

**A member says "I got nothing".** Check `pn_digest_sends` for their uid and date, then their
effective level and global setting in ProjectHub. Observers get a digest only when
at least one of their projects is at digest level.

**Complaints and bounces.** A `complained` event for tag `commons-digest` turns all group email off for
that member in Nextcloud. A permanent `failed` marks their last row `bounced`; the job then skips
that address until the portal email changes.

## Metrics note

`member_digest_*` counters are recorded by whichever process runs the job. The job runs in
`commons-job-worker`, which Prometheus does not scrape, so alerts use the scheduler gauges from
`commons-api` plus the background-job probe (`commons_background_job_*`). The ledger table is the
per-run source of truth.

# Message Board email and reply by email

## What sends what

Immediate email for new Message Board posts and comments, and posting a Board comment by replying
to that email. **Nextcloud decides who is mailed** (level, mentions, picks, global off, tier); the
portal never re-interprets levels, it only mails the recipients Nextcloud returns.

Flow: `commons-api` cron `* * * * *` -> `POST .../internal/notify/events` (cursors in `pn_event_cursor`,
a missing cursor means "start from now") -> rows in `pn_events` -> durable job `projecthub.board-fanout
{eventKey}` (comments are delayed `PN_COALESCE_SECONDS`, default 120, and merged per post) ->
`commons-job-worker` calls `.../notify/collect`, renders, sends through Mailgun (tag `commons-board`, from
`board@`) and writes one `pn_deliveries` row per recipient **before** the Mailgun call.

Reply: the mail's `Reply-To` is `post+<token>@${ORG_DOMAIN}`. Mailgun posts it to the
inbound webhook; with `EMAIL_REPLY_POSTING` on, `emailInbox.controller.ts` routes it (before any
attachment is stored, never saved to `email_inbox`, never auto-forwarded) to
`emailReplyPost.service.ts`, which calls `.../internal/email-reply` (its own secret) and records the
outcome in `email_reply_posts`.

## Switches

| Where | Name | Meaning |
|---|---|---|
| portal | `PROJECT_NOTIFY_MODE` | `off` (default; the tick makes **no** Nextcloud call), `dryrun` (files, no mail), `pilot` (only `PROJECT_NOTIFY_PILOT_UIDS`), `on` |
| portal | `PROJECT_NOTIFY_PILOT_PROJECT_IDS` | comma separated ProjectHub project ids; when set, `dryrun` and `pilot` handle only those projects' posts and comments (others are recorded as skipped, `pilot_project`). Ignored at `on` |
| portal | `EMAIL_REPLY_POSTING` | off unless `1`/`true`/`on`/`yes`; off means reply addresses are handled exactly as before |
| portal | `EMAIL_REPLY_MAX_CHARS` | can only lower the limit (clamped to 983) |
| portal | `PN_CIRCUIT_MAX_EVENTS` (20), `PN_CIRCUIT_WINDOW_MINUTES` (10), `PN_MAX_SENDS_PER_HOUR` (300), `PROJECT_NOTIFY_STALE_MINUTES` (60), `PROJECT_NOTIFY_IGNORE_UIDS` (cms-svc) | guards |
| Nextcloud | app config `projecthub email_mode` | off makes notify calls answer 503 |
| Nextcloud | app config `projecthub email_reply_mode` | off makes the email-reply call answer 503 (members then get a one-a-day notice) |

Restart **both** `commons-api` and `commons-job-worker` after any env change.

## First-time setup (names only)

1. Generate `PROJECTHUB_EMAIL_REPLY_SECRET` (32+ characters, different from the notify secret).
   Nextcloud: `occ config:app:set projecthub email_reply_secret --sensitive --value <it>` as `nextcloud`.
2. Apply the project-notifications board migration under `server/migrations/`.
3. Portal env: `PROJECTHUB_NOTIFY_SECRET`, `PN_UNSUB_SECRET` (already set for the digest),
   `PROJECTHUB_EMAIL_REPLY_SECRET`, then `PROJECT_NOTIFY_MODE=dryrun` and `PROJECT_NOTIFY_PILOT_UIDS`.
4. Nextcloud: `email_mode` must include board mail; set `email_reply_mode` last.
5. Restart both services; read the dry-run files; move to `pilot`, then `on`.
6. Mailgun: the existing event webhook must receive `complained` and `failed` for tag `commons-board` too
   (same endpoint). Inbound route already forwards `*@${ORG_DOMAIN}`.
7. Only after mail is live, set `EMAIL_REPLY_POSTING=on` and `email_reply_mode`.

## Triage

**Poller stale / failing.** `journalctl -u commons-api | grep project-notify`. A repeating failure is
logged once. 503 = `email_mode` off in Nextcloud, 401 = secret mismatch or clock skew over 120 s,
403 = not loopback / `www` URL.

**Circuit breaker open.** More than `PN_CIRCUIT_MAX_EVENTS` real events in the window (a bulk import or
a loop). Sending is held and cursors do not move. Look at `SELECT kind, author_uid, count(*) FROM
pn_events WHERE created_at > now() - interval '30 minutes' GROUP BY 1,2`. If the burst is legitimate
or junk, set `PN_CIRCUIT_RESET=1`, restart `commons-api`, then **remove it again**: events up to the
reset moment are skipped (`skip_reason = circuit_reset`), never mailed late.

**Dead letter.** `SELECT id, attempts, left(last_error,160) FROM background_jobs WHERE
job_type='projecthub.board-fanout' ORDER BY id DESC LIMIT 10`. The ledger is per recipient, so a
retry resends only recipients without a `done` row. `outcome = unknown` is never resent: check Mailgun
by `mailgun_id` or time.

**Reply outcomes** (`email_reply_posts.outcome`, metric `email_reply_outcomes_total`):

| Outcome | What the member gets |
|---|---|
| `posted` | the comment (no email) |
| `posted_attachments_dropped` | the comment, plus a notice that attachments were not included |
| `duplicate` | nothing (retry of a message already posted) |
| `too_long` | a notice naming the limit with the post link; never truncated |
| `forbidden_observer` | the "I'd like to participate" link |
| `token_expired`, `comments_closed` | a notice with the post link |
| `token_invalid`, `sender_mismatch`, `forbidden`, `unsupported_type` | a generic notice, at most 3 a day |
| `empty_body` | a notice |
| `disabled` | a notice, at most once a day |
| rate limits, loop, failed sender authentication, no Message-ID | nothing (a notice to an unproven From would be backscatter) |
| `nc_unavailable` | the webhook answers 503 so Mailgun retries |

**Reply length.** The limit is Nextcloud's `BoardPolicy::COMMENT_MAX` = 1000 characters, checked
**including** the 17-character "(sent by email)" suffix, so the true ceiling is 983 characters of text.
The limit stays at 1000 because core's `ICommentsManager` hydrates every read through `setMessage()` with
that default and throws on a longer row (Talk avoids this with its own manager subclass); raising it needs
a ProjectHub-owned comment reader and core's DAV/Comments UI would still fail on such rows. The portal caps at 980 and
`EMAIL_REPLY_MAX_CHARS` can only lower it. Over the limit, the portal asks Nextcloud with an empty
text (which runs every check and posts nothing) to get the links for the notice.

**Complaints and bounces.** `complained` for tag `commons-board` turns all group email off for that member
(matched by address hash against `pn_deliveries`); a permanent `failed` marks the row `bounced` and
the fanout skips that address until the portal email changes. Notices use tag `commons-board-notice`,
which is deliberately ignored here.

## Metrics note

`project_notify_poll_*`, `project_notify_mode`, `project_notify_circuit_open` and
`email_reply_outcomes_total` come from `commons-api` (scraped). `project_notify_deliveries_total` and
`project_notify_events_total{outcome}` for fanout are recorded in `commons-job-worker` (not scraped); use
the background-job probe and `pn_deliveries`.

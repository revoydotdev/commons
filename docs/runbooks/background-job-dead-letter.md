# Runbook — BackgroundJobDeadLettered

**Alerts:** `BackgroundJobDeadLettered` (critical), `BackgroundJobDeadLetterBacklog`,
`BackgroundJobsStuck`, `BackgroundJobsProbeBlind` (warning)
**Metric source:** `/usr/local/lib/commons-monitoring/check-background-jobs.sh` via
`commons-background-jobs.timer` (5 min) → node_exporter textfile collector

## Why this exists

A scheduled sync job dead-lettered on every run between deployments and **nothing
fired**. The alerting stack was healthy the entire time — every target up, every
rule loaded, Alertmanager routing, Watchdog beating. There was simply no metric
for the job queue.

Two things made it invisible:

1. **`background_jobs` was never exported.** Prometheus knew no metric
   containing the string "job" other than its own scrape labels.
2. **The systemd view was healthy by construction.** The enqueue unit only
   *enqueues*; it exits 0 whether or not the work later succeeds, so
   `commons_systemd_failed_units` stayed at zero all month. *A unit succeeding is
   not the work succeeding.*

The user-visible symptom was stale data in a downstream view — never an error
page.

## Triage

```bash
${COMMONS_HOST} "psql 'postgresql://commons@127.0.0.1:5432/commons_portal?sslmode=disable' \
  -c \"SELECT id, job_type, status, attempts, completed_at, left(last_error,120) AS err
       FROM background_jobs WHERE status='dead_letter' ORDER BY id DESC LIMIT 10\""
```

`last_error` is often only `Request failed with status code 401` — accurate and
useless on its own. Reproduce the job handler directly to see the actual failing
request:

```bash
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && \
  sudo -u http env NODE_ENV=production node -e \"
    import('./config/environment.js').then(async () => {
      const { runSync } = await import('./services/sync/sync.service.js');
      try { console.log(await runSync({ dryRun: true })); }
      catch (e) { console.log(e.response?.status, e.config?.method, e.config?.url); }
    })\""
```

## Causes seen so far

| Symptom | Cause | Fix |
|---|---|---|
| 401 on every attempt, credential verifiably valid | A `www.` URL in server-to-server config. nginx 308s www → apex; that is cross-host, so every HTTP client drops `Authorization`. | Use the apex. `canonicalServiceUrl()` in `server/config/environment.ts` strips it for `NEXTCLOUD_URL`. |
| A hand-run script succeeds but the queued job keeps failing | **`commons-job-worker.service` is a second reader of `.env.production`.** Restarting `commons-api` does not touch it. | `sudo systemctl restart commons-job-worker.service` — restart **both** after any env change. |
| Job never attempted at all | The job is manual-only since a deploy removed its timer, or the enqueue succeeded while the worker was down. | Start the enqueue unit (`systemctl start <enqueue-unit>.service`); check the worker is running. |

## Retry after fixing

```bash
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && \
  sudo -u http env NODE_ENV=production node scripts/enqueueSyncJob.mjs --leg=calendar"
```

Then confirm it reaches `succeeded` — not merely that it stopped erroring:

```bash
${COMMONS_HOST} "psql '...' -c \"SELECT id,status,attempts,completed_at FROM background_jobs ORDER BY id DESC LIMIT 3\""
```

Clear triaged rows so `BackgroundJobDeadLetterBacklog` returns to green and the
next real failure is visible against a clean baseline.

## Note on the alert split

`BackgroundJobDeadLettered` fires on failures in the **last 24h** — actionable
and self-clearing. `BackgroundJobDeadLetterBacklog` counts **outstanding** rows
and is deliberately warning-only, because dead-letter rows persist until a human
deletes them and a critical alert on them would latch forever.

# Runbook: MembershipSubmissionsBacklogAging

## Symptom
`membership_submission_oldest_pending_seconds > 3600` for 15m. The membership staging queue holds a submission that has not reached NocoDB for over an hour, so a person who applied is not yet in the Membership table. `MembershipSubmissionsStuck` is the related alert for submissions that exhausted retries; see `nocodb-record-write-rejected.md`.

## First look
```
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/metrics | grep membership_submission"
${COMMONS_HOST} "curl -s http://127.0.0.1:5000/api/healthz | python3 -m json.tool"
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && sudo -u http env NODE_ENV=production node scripts/replaySubmissions.mjs --list"
```
`--list` shows each stuck submission and the last error.

## Causes
1. NocoDB unreachable or redirecting: `nocodb-integration-redirect.md`, `nocodb-high-error-rate.md`.
2. NocoDB rejecting the write (field validation, 422): `nocodb-record-write-rejected.md`.
3. `commons-job-worker.service` is not running, or has stale env after an env change. Restart both `commons-api` and `commons-job-worker` after any `.env.production` edit.

## Fix
Fix the cause, then redeliver: `node scripts/replaySubmissions.mjs --all` (same invocation as above). Confirm `membership_submission_oldest_pending_seconds` drops to 0. Do not replay in bulk until the cause is fixed; a replay against a rejecting NocoDB only burns retries.

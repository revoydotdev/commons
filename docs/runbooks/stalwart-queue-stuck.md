# Runbook — StalwartQueueStuck / StalwartDeliveryFailures / StalwartQueueProbeFailing

**Alerts:** `StalwartQueueStuck`, `StalwartDeliveryFailures`, `StalwartQueueProbeFailing` (all warning)
**Metric source:** `/usr/local/lib/commons-monitoring/check-stalwart-queue.sh` via
`commons-stalwart-queue.timer` (5 min) → node_exporter textfile collector
**Mail server:** `stalwart-mail.service` on ${COMMONS_HOST}; admin API `127.0.0.1:8443`

## Why this exists

The outbound queue sat stuck for months and nothing noticed. Stalwart kept
answering its admin API and its SMTP listeners, so every existing target stayed
green. Mail was accepted and then never left the box. A listener being up says
nothing about the queue behind it, so the probe reads the queue itself.

## What the metrics mean

| Metric | Meaning |
|---|---|
| `commons_stalwart_probe_success` | `1` only when the queue API was read and parsed. `0` means the probe is blind, not that the queue is empty. |
| `commons_stalwart_queue_messages` | Messages in the queue (the API's `total` when present). |
| `commons_stalwart_queue_oldest_message_age_seconds` | Age of the oldest queued message. `0` when empty. |
| `commons_stalwart_queue_recipients{status}` | Queued **recipients** (one message can have several) by class: `scheduled` (waiting for its next attempt), `temp_failure` (relay said try later), `perm_failure` (relay refused for good), `other`. |
| `commons_stalwart_queue_max_retry_num` | Highest `retry_num` across queued recipients. A climbing value means retries are running and not succeeding. |
| `commons_stalwart_queue_check_timestamp_seconds` | Last successful queue read. Stale = probe not running. |

On a failed read the probe writes only `probe_success 0` and the timestamp. The
other metrics are absent on purpose, so an outage never looks like an empty queue.

## Triage

1. Read the probe's own verdict (runs the probe into a scratch directory):

   ```bash
   ${COMMONS_HOST} "sudo mkdir -p /tmp/stalwart-probe && sudo /usr/local/lib/commons-monitoring/check-stalwart-queue.sh --out /tmp/stalwart-probe; cat /tmp/stalwart-probe/commons_stalwart_queue.prom"
   ```

   If `probe_success 0`, read the reason from the unit's journal:
   `${COMMONS_HOST} "journalctl -u commons-stalwart-queue -n 20"`. Common causes are
   `stalwart-mail.service` down, the admin secret moved in `config.toml`, or the
   API listener not on 8443.

2. Read Stalwart's own account of delivery:

   ```bash
   ${COMMONS_HOST} "sudo journalctl -u stalwart-mail --since '-2h' | grep -i -E 'queue|delivery' | tail -n 80"
   ```

3. Check routing. In Stalwart 0.15 routing lives in **DB settings**, not in
   `config.toml`. The `[queue.outbound] next-hop` and `[remote.*]` blocks in
   `/etc/stalwart-mail/config.toml` are the pre-0.13 syntax and are **ignored**;
   editing them changes nothing. The settings that matter:

   - `queue.strategy.route` — local domains route to `local`, everything else to `mailgun`.
   - `queue.route.mailgun` — type `relay`, `smtp.mailgun.org:587`, STARTTLS, user `stalwart-relay@${ORG_DOMAIN}`.

   Read them through the settings API (admin credentials are read by the probe
   itself; do not print them):

   ```
   GET /api/settings/list?prefix=queue
   ```

   A `queue.route.mailgun` that has lost its credentials or host shows up as
   `temp_failure` rows with connection or auth errors in the journal, and the
   queue depth climbs.

4. Decide by failure class:

   | Recipients | Usual reading | Action |
   |---|---|---|
   | `scheduled` only, age growing | Retries not yet due, or the scheduler is stalled | Check `stalwart-mail.service` is active and not restarting. |
   | `temp_failure`, `max_retry_num` rising | Relay or network trouble that may clear itself | Check Mailgun status and DNS from the box. Wait one cycle before retrying by hand. |
   | `perm_failure` | Recipient or sender rejected for good | Read the bounce reason, fix the address or sender, then remove the message. Do not retry blindly. |

## Retrying

Retry only after the cause is fixed, otherwise the same messages fail again and
climb their retry count.

- Stalwart webadmin shows queued messages with a per-message retry action. Use
  it when the admin UI is reachable.
- Scripted: `PATCH /api/queue/messages/<id>` on `127.0.0.1:8443`. The request
  body shape is **not verified on this box**. Check it against the webadmin's
  network traffic or the Stalwart version's API docs before sending anything.

All access to ${COMMONS_HOST} goes through the `${COMMONS_HOST}` wrapper. Never use bare
`ssh` or `scp`.

## Verify recovery

```bash
${COMMONS_HOST} "sudo mkdir -p /tmp/stalwart-probe && sudo /usr/local/lib/commons-monitoring/check-stalwart-queue.sh --out /tmp/stalwart-probe; cat /tmp/stalwart-probe/commons_stalwart_queue.prom"
```

Expect `probe_success 1`, the age falling toward `0`, and no `temp_failure` or
`perm_failure` rows. The alerts clear once the condition has been false for their
`for:` window.

## Related

- `docs/runbooks/background-job-dead-letter.md` for the durable job queue (a different queue).
- `docs/runbooks/systemd-unit-failed.md`. A unit that exits 0 while the work fails is not caught there.
- `docs/adr/0011-tokenized-reply-relay-stalwart-mailgun.md` for why mail relays through Mailgun.

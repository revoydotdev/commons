# Runbook — the status page and its remediation agent

Covers `/admin/status`, the poller that feeds it, and the unattended agent that
writes incident prose and remediates.

Unlike the other runbooks here, this one is not tied to a single alert. It is
what you read when the **status page itself** looks wrong, or when the agent
does something you did not expect.

---

## Kill switch — read this first

The agent runs unattended with production authority. To stop it **now**:

```bash
# 1. Stop new runs being dispatched.
${COMMONS_HOST} "sudo systemctl stop commons-remediation-webhook.service"

# 2. Kill anything already running.
${COMMONS_HOST} "sudo systemctl stop 'commons-remediation-agent@*.service'"

# 3. Keep it stopped across a reboot.
${COMMONS_HOST} "sudo systemctl disable commons-remediation-webhook.service"
```

The status page keeps working — colours, incidents, and the Current Issues
teardown are all the poller's job, not the agent's. You lose only the
agent-written prose (new incidents show "Investigating — description pending")
and automatic remediation.

A softer option, if you want diagnosis but no actions: set
`REMEDIATION_DRY_RUN=1` in `/etc/commons-remediation/env` and restart the webhook
service. The agent will still investigate and write prose, but log intended
commands instead of running them.

---

## How the pieces fit

```
Prometheus ──> Alertmanager ─┬─> email (unchanged)
                             └─> commons-remediation-webhook.service (127.0.0.1:5055)
                                   └─> systemctl start commons-remediation-agent@<service>
                                         └─> claude -p --model <model>

Alertmanager <── commons-status-poller.timer (every 30s)
                   └─> status_current / status_transitions / status_incidents
                         └─> GET /api/admin/status/overview ──> /admin/status
```

The split that matters: **the poller owns everything the page shows.** The agent
can write exactly one column, `status_incidents.prose`, and only through
`server/scripts/statusProse.mjs`. It cannot resolve an incident, so no agent
failure can strand a resolved issue under "Current Issues".

---

## Symptom: every lamp is grey and a staleness banner is showing

The poller has not written in over 2 minutes. In order of likelihood:

```bash
${COMMONS_HOST} "systemctl status commons-status-poller.timer commons-status-poller.service"
${COMMONS_HOST} "journalctl -u commons-status-poller.service -n 50 --no-pager"
${COMMONS_HOST} "curl -sS localhost:9093/api/v2/alerts | head -c 200"
```

- **Timer not running** → `sudo systemctl enable --now commons-status-poller.timer`.
- **Alertmanager unreachable** → this is a real incident; see
  `alertmanager-down.md`. Grey lamps are correct behaviour here, not a bug: the
  page refuses to report green from an absence of data.
- **Poller erroring on Postgres** → see `postgres-down.md`.

Grey means "we cannot see", never "it is fine". Do not treat it as an all-clear.

## Symptom: lamps look right but "Current Issues" is empty during an outage

Expected briefly. The poller opens an incident on the same tick it turns the
lamp, so a gap of more than ~30s means the poller turned the lamp but failed to
insert. Check for a constraint error:

```bash
${COMMONS_HOST} "journalctl -u commons-status-poller.service -n 30 --no-pager | grep -i error"
```

A likely cause is a service in `serviceMap.js` with no row in `status_services`
— the poller logs `status: unknown service_key, skipping` for that case. Fix by
adding the seed row; the migration is idempotent and safe to re-run.

## Symptom: an alert is firing but no circle changed

The alert maps to no service. That is deliberate for `Watchdog` and
`AlertmanagerDown`, and a gap for anything else. `serviceMap.js` is hand
maintained against `docs/infra/monitoring/prometheus/rules/commons.yml`; a rule
added since then paints nothing until it gets an entry.

## Symptom: an incident is stuck open after the service recovered

The poller resolves on the transition **to green**. If a lamp is green but the
incident is still open, the resolve failed — check the poller journal. As a
manual fix:

```bash
${COMMONS_HOST} "psql \"\$DATABASE_URL\" -c \"UPDATE status_incidents SET resolved_at = now() \
  WHERE service_key='<key>' AND resolved_at IS NULL\""
```

Note that an incident correctly stays open while the service is `unknown`. That
is not stuck — we simply cannot assert recovery.

---

## Reading an agent run

Every run has a `run_id`. Start from the audit table:

```bash
${COMMONS_HOST} "psql \"\$DATABASE_URL\" -c \"SELECT created_at, action_type, detail \
  FROM status_agent_actions WHERE service_key='<key>' ORDER BY created_at DESC LIMIT 40\""
```

`run_started` with no matching `run_completed`/`run_failed`/`run_timeout` means
the run is either in flight or was killed hard. The full transcript, including
every tool call and result, is at:

```
/var/log/commons-remediation/<run_id>.jsonl
```

Audit rows to expect, in order: `run_started` → `prose_written` →
zero or more `command_executed` → one terminal row.

## Authentication

The agent signs in with **Claude Code OAuth**, not an API key. Its grant lives in
its own HOME, `/var/lib/commons-remediation/.claude/`, set by the unit.

It is a **separate grant from your personal `claude` session on purpose.** One
OAuth grant copied into two places refreshes independently, and a rotation in
either can log the other out — which would strand both the agent and your own
CLI at the same time.

Check it:

```bash
${COMMONS_HOST} "sudo -u http env HOME=/var/lib/commons-remediation claude auth status --text"
```

Re-establish it (interactive, needs a browser — this is the one step that cannot
be automated):

```bash
${COMMONS_HOST} "sudo -u http env HOME=/var/lib/commons-remediation claude setup-token"
```

### Symptom: incidents open but prose never appears

Almost always an expired session. The wrapper preflights `claude auth status`
before each run and records:

```
run_failed | claude auth status failed — re-run: ... claude setup-token
```

so this shows up in `status_agent_actions` rather than as a silent no-op. Until
it is fixed, incidents stay at "Investigating — description pending" and no
remediation happens. The status page itself is unaffected: lamps, incidents, and
the Current Issues teardown are all the poller's job.

## Symptom: the agent never ran for a firing alert

Work down this list:

0. **Session expired.** See Authentication above — check
   `status_agent_actions` for a `run_failed` mentioning `claude auth status`.
1. **Alert is on the exclusion list.** Cert expiry, disk space, and the
   `*Stale` probe-health alerts deliberately do not wake the agent. They still
   paint circles and get templated prose. See `AGENT_EXCLUDED_ALERTS` in
   `serviceMap.js`.
2. **Rate cap.** Max 3 runs per service per rolling hour; look for
   `run_skipped_rate_limit` rows.
3. **Cooldown.** A `run_started` in the last 10 minutes with no terminal row
   blocks a new run; look for `run_skipped_cooldown`. (`run_skipped_concurrent`
   is the third guard — the wrapper losing the flock race.)
4. **Webhook not delivering.**
   ```bash
   ${COMMONS_HOST} "journalctl -u commons-remediation-webhook.service -n 50 --no-pager"
   ${COMMONS_HOST} "curl -sS localhost:9093/api/v2/status | grep -i webhook"
   ```
5. **Dispatch denied.** The receiver needs the sudoers rule in
   `/etc/sudoers.d/commons-remediation`; a denial shows as `dispatch failed` in its
   journal and in `/var/log/auth.log`.

## Symptom: the agent tried a command and was denied

Correct behaviour. `/etc/sudoers.d/commons-remediation` is the boundary on what an
unattended agent may do to production, and every entry traces to a command an
existing runbook prescribes. The skill tells the agent to escalate rather than
route around a denial.

If the denied command is genuinely one the runbooks prescribe, add it to the
allowlist deliberately — validate with `sudo visudo -c` before activating, since
a malformed sudoers file can lock the host out of `sudo` entirely.

## Symptom: the agent wrote misleading prose

Prose is advisory text on an internal page; it changes no system state. Correct
it by hand:

```bash
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && \
  sudo -u http env NODE_ENV=production node scripts/statusProse.mjs \
  --incident-id <id> --text 'Corrected description.'"
```

If it happens repeatedly, that is a signal to put the agent back into
`REMEDIATION_DRY_RUN=1` and read a few transcripts before restoring authority.

---

## Install / re-install

```bash
# Units
cat docs/infra/systemd/commons-status-poller.service | ${COMMONS_HOST} "sudo tee /etc/systemd/system/commons-status-poller.service >/dev/null"
cat docs/infra/systemd/commons-status-poller.timer   | ${COMMONS_HOST} "sudo tee /etc/systemd/system/commons-status-poller.timer >/dev/null"
cat docs/infra/systemd/commons-remediation-webhook.service | ${COMMONS_HOST} "sudo tee /etc/systemd/system/commons-remediation-webhook.service >/dev/null"
cat 'docs/infra/systemd/commons-remediation-agent@.service' | ${COMMONS_HOST} "sudo tee '/etc/systemd/system/commons-remediation-agent@.service' >/dev/null"

# Agent wrapper + skill + runbook mirror
${COMMONS_HOST} "sudo install -d -m 0755 /usr/local/lib/commons-monitoring/{skills,runbooks}"
cat docs/infra/commons-scripts/remediation-agent.sh | ${COMMONS_HOST} "sudo tee /usr/local/lib/commons-monitoring/remediation-agent.sh >/dev/null && sudo chmod 0755 /usr/local/lib/commons-monitoring/remediation-agent.sh"

# Env file (fill in the real secrets first) and sudoers
${COMMONS_HOST} "sudo install -d -o root -g http -m 0750 /etc/commons-remediation"
${COMMONS_HOST} "sudo visudo -cf /etc/sudoers.d/commons-remediation"

${COMMONS_HOST} "sudo systemctl daemon-reload && \
  sudo systemctl enable --now commons-status-poller.timer commons-remediation-webhook.service"
```

## Smoke test

Pushes a synthetic alert through the whole chain without touching any real
service. It expires itself after 5 minutes.

```bash
${COMMONS_HOST} "amtool alert add StatusPageSmokeTest severity=warning \
  --alertmanager.url=http://127.0.0.1:9093 --end=\$(date -u -d '+5 min' +%FT%TZ)"
```

Add a temporary `StatusPageSmokeTest` entry to `serviceMap.js` first if you want
it to paint a circle. Then confirm the lamp goes yellow, an incident opens,
prose lands, and — after the alert expires — the lamp returns to green and the
incident appears under Prior Incidents with no manual action.

## Related

- `alertmanager-down.md`, `target-down.md` — when the pipeline itself is the problem
- `blackbox-probe-failing.md` — the alert behind most red lamps
- `../infra/monitoring/` — Prometheus, Alertmanager, blackbox configs
- Repository operations notes — production access, service topology, known gotchas

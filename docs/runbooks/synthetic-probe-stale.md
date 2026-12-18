# Runbook: SyntheticProbeStale

## Symptom
`time() - synthetic_probe_last_run_timestamp_seconds > 600` — the synthetic probe hasn't run in >10m (the timer is broken, not the flow).

## First look
```
${COMMONS_HOST} "systemctl list-timers commons-synthetic-probe.timer --no-pager"
${COMMONS_HOST} "systemctl status commons-synthetic-probe.timer commons-synthetic-probe.service --no-pager | head -30"
${COMMONS_HOST} "sudo journalctl -u commons-synthetic-probe -n 60 --no-pager"
```

## Common causes
1. **Timer inactive/disabled** — `systemctl enable --now commons-synthetic-probe.timer`.
2. **Service crash-loops** — env/secret missing in `/etc/commons-synthetic-probe/env`; journalctl shows the error.
3. **Clock skew** — rare; check host time.

## Fix
Re-enable/repair the timer; confirm `systemctl list-timers` shows a near-future NEXT and the metric timestamp advances.

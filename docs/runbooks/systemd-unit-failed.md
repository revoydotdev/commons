# Runbook — SystemdUnitFailed

A systemd unit has been in the `failed` state for 15 minutes.

## Why this alert exists

Previously nothing watched systemd. A scheduled `commons-*` service failed on
every run for days while every Prometheus target stayed green and every rule
stayed inactive, because a failing unit produced no metric anyone was alerting
on. It surfaced only when someone ran `systemctl list-units --state=failed` by
hand during an audit.

Treat a firing instance as a real unhandled failure. The alert says nothing
about *which* unit: unit names are unbounded, so putting them in a metric label
would be a cardinality hazard. They go to the probe's journal instead.

## First look

```bash
${COMMONS_HOST} "systemctl list-units --state=failed --no-pager"
${COMMONS_HOST} "journalctl -u commons-failed-units -n 20 --no-pager"   # names, most recent first
```

Then, for the named unit:

```bash
${COMMONS_HOST} "systemctl status <unit> --no-pager"
${COMMONS_HOST} "journalctl -u <unit> -n 50 --no-pager"
```

## Likely causes

- **A oneshot that exceeded its own internal guard.** A past case: the unit
  allowed 3h (`TimeoutStartSec=3h`) but the script armed a 30-second force-exit
  backstop at module load, so it killed its own work mid-run. If a script exits
  non-zero at a suspiciously round elapsed time, suspect a guard inside the
  script before you suspect the unit.
- **An upstream dependency was down when the timer fired.** Check whether the
  unit has `After=`/`Requires=` on something that was restarting.
- **A credential expired** — several `commons-*` units authenticate to NocoDB,
  Nextcloud, or Mailgun.

## Clearing it

Fix the cause, then:

```bash
${COMMONS_HOST} "sudo systemctl reset-failed <unit>"
${COMMONS_HOST} "sudo systemctl start <unit>"      # oneshots: confirm it now succeeds
```

`reset-failed` alone clears the state without fixing anything — the alert will
return on the unit's next scheduled run. Only use it after the run actually
succeeds.

## Related alerts

- **SystemdUnitProbeBroken** (`== -1`) — the probe ran but could not enumerate
  units, so a `0` would be a lie. The metric deliberately never reports zero on
  a read failure.
- **SystemdUnitProbeStale** — the timer is dead or the textfile metric is stale,
  which means unit failures are unmonitored again. Same class of blind spot this
  alert was created to close.

## Related

- `docs/infra/monitoring/textfile-probes/check-failed-units.sh` — the probe
- [Watchdog](./watchdog.md), [TargetDown](./target-down.md)

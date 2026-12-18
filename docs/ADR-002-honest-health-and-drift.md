# ADR-002: Honest health and drift

- **Status:** Accepted
- **Scope:** `packages/core/src/health.mjs`, plugins, ops module, monitoring
- **License:** AGPL-3.0-or-later, copyright SL Revoy / Commons contributors

## Context

Commons aggregates health from identity, every enabled plugin and the ops
module, and uses reconciliation reports to detect drift between desired and
upstream state. Naive implementations have two failure modes:

1. **Optimistic health:** a plugin with no probes, an unreachable upstream, or a
   timeout returns `ok` by default; "no data" is indistinguishable from "all
   clear", so monitoring stays green during an outage.
2. **Optimistic drift:** reconciliation that fails to read upstream state, or
   that only checks a subset of resources, still reports `inSync: true`; or
   repair reports success without verifying the upstream actually changed.

These failure modes hide real incidents and make alerts untrustworthy. The
platform needs health and drift semantics that are explicitly honest about
missing or partial information.

## Decision

### Health vocabulary and aggregation

1. **Four statuses only:** `ok`, `degraded`, `down`, `unknown`. Any missing,
   malformed or unrecognised probe status normalises to `unknown`.
2. **Worst wins:** aggregation precedence is `down > degraded > unknown > ok`.
   Unrecognised status values are normalised before aggregation.
3. **Empty is unknown:** a health report with no probes aggregates to `unknown`,
   never `ok`. A plugin that cannot determine state must emit an explicit probe
   explaining why.
4. **Unknown is not healthy:** `/api/healthz` returns HTTP 200 only when the
   aggregate is `ok`; everything else returns 503. The
   `CommonsHealthDownOrUnknown` alert fires when the aggregate metric reports
   `status="down"` or `status="unknown"`.
5. **Structured reports:** health returns `{ status, probes, total, counts,
   summary?, checkedAt? }`, where each probe has `name`, `status` and optional
   non-secret `message`/`latencyMs`/`details`. Expected upstream unreachability
   is reported as `down`/`unknown` probes; unexpected exceptions in a plugin
   health call are caught by the app and treated as `down`.
6. **Metrics reflect reality:** `commons_health_status{status}` exposes one-hot
   values for all statuses so a missing scrape is distinguishable in
   Prometheus (and `commons_up` covers process liveness).

### Drift and repair semantics

1. **`inSync` requires positive observation.** A `DriftReport` may set
   `inSync: true` only after a successful comparison that observed the managed
   upstream state and found no actionable drift. Failed reads, unconfigured
   plugins, timeouts or incomplete checks return `inSync: false` with
   `status` `down`/`unknown` and an explanatory item.
2. **Drift items are explicit:** `kind` is `missing`, `extra`, `mismatched` or
   `unmanaged`; items carry stable ids, optional non-secret expected/actual
   values, and `repairable`.
3. **Unmanaged is not drift to delete.** Objects outside Commons's management
   scope are reported as `unmanaged` with `repairable: false` for operator
   awareness; repair never deletes them.
4. **Repair only fixes repairable items and reports truthfully.** `repair`
   returns `repaired` ids for changes actually applied and `failed` entries with
   reasons. Idempotent retries are safe; success is confirmed by re-running
   `reconcile` and observing `inSync: true` with zero actionable items.
5. **Repair never invents desired state.** Source-of-truth changes go through
   the audited command/membership path; repair converges upstream to that
   state only.
6. **Version bounds are part of honesty.** `versionPins` (provider/min/max/
   reason ranges) and the Nextcloud `checkUpgradeGuard` fail closed with
   `allowed: false` when compatibility is unknown or outside the declared range
   instead of assuming an upgrade is safe.
7. **Zero-valued series are emitted.** Metrics such as
   `commons_plugin_drift_items{plugin}` and `commons_jobs_dead_letters` are
   present at `0` so dashboards and alerts can distinguish healthy silence from
   a broken exporter.

### Monitoring consequences

The bundle in `deploy/monitoring/alerts.yml` alerts on the honest states:
`CommonsDeadLetterJobs` (dead-letter count > 0), `CommonsPluginDriftDetected`
(actionable drift items > 0 for 10m), `CommonsHealthDownOrUnknown` (aggregate
`down` or `unknown` for 5m), and `CommonsJobWorkerStale` (worker heartbeat older
than five minutes). Operator procedures are in [`docs/RUNBOOKS.md`](RUNBOOKS.md).

## Consequences

### Positive

- Outages and unknown states page instead of appearing healthy; missing probes
  cannot masquerade as success.
- Operators can trust `inSync: true` and `repaired` lists as evidence of
  observed state, reducing risky manual cleanups.
- Health and drift reports share one vocabulary and aggregation rule, making
  plugin behavior uniform and easy to test.
- Prometheus series distinguish zero from absent, and alerts have deterministic
  semantics.

### Negative / trade-offs

- Plugins must implement explicit unknown/down paths and bounded timeouts;
  "assuming success" shortcuts are disallowed.
- Transient upstream read failures can raise `unknown` health and wake
  operators; alert `for` durations and runbook triage absorb short blips.
- `ok` may be reported less often than with optimistic defaults; that is the
  intended signal quality.
- Drift detection covers only resources a plugin explicitly checks. Adding new
  managed resources requires updating reconcile and its tests.

## Alternatives considered

1. **Binary healthy/unhealthy with `ok` default.** Simpler, but collapses
   degraded/unknown and silently reports healthy when data is missing.
   Rejected.
2. **Treat empty probe sets as `ok`.** Convenient for stubs, but makes an
   unconfigured or broken plugin look healthy and defeats monitoring.
   Rejected.
3. **Boolean `drift: true/false` without item detail or missing-data
   distinction.** Cannot explain what drifted, cannot gate repair safely and
   makes "couldn't check" indistinguishable from "clean". Rejected.
4. **Automatic repair of all detected differences.** Risks deleting unmanaged
   data and racing admins; conflicts with the plugin architecture ADR.
   Rejected.
5. **Separate status taxonomies per plugin.** Increases expressiveness but
   breaks cross-plugin aggregation and alerts. Rejected; plugins may add
   detail via probes and `details`, not new statuses.

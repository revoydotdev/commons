# Commons plugin contract

Plugins connect Commons to an upstream application (NocoDB, Nextcloud, mail or
a new integration). They are pure ESM Node 20+ modules with no external npm
dependencies, and they depend only on `@commons/core` contracts. This guide
describes contract version 1 (still valid) and, in the final section, the
additions in version 2: the factory shape, lifecycle hooks,
reconciliation, repair, health, version pins, error handling and testing.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Factory and shape

Every plugin module exports a factory named `create<Name>Plugin(config)` that
returns a plugin object:

```js
// plugins/example/plugin.mjs
import { aggregateHealth } from '@commons/core';

export function createExamplePlugin(config = {}) {
  return {
    id: 'example',
    contractVersion: 1,
    capabilities: ['members', 'sso-group-sync'],
    versionPins: [
      { provider: 'example', min: '2.0.0', max: '2.99.99', reason: 'tested API range' },
    ],
    infra: {
      services: ['example-app'],
      requiredEnv: ['EXAMPLE_URL', 'EXAMPLE_ADMIN_TOKEN'],
    },
    async onUserProvisioned(context, member) { /* ... */ },
    async onAccessChanged(context, event) { /* ... */ },
    async onSiloCreated(context, silo) { /* ... */ },
    async reconcile(context) { /* ... */ },
    async repair(context, drift) { /* ... */ },
    async health(context) { /* ... */ },
  };
}
```

Required properties:

| Property | Meaning |
| --- | --- |
| `id` | Stable lowercase identifier matching the plugin directory and ops configuration. |
| `contractVersion` | `1` or `2`. Version 2 adds `provides` and `sovereignty` (see "Contract v2" below). `validatePluginManifest` rejects other values. |
| `capabilities` | Array of capability names the plugin implements (for example `cap-nocodb-read`, `cap-nocodb-edit`, `cap-nextcloud`, `members`, `mail-reply`). |
| `health(context)` | Required. Returns a `HealthReport`; never throws for expected upstream unreachability. |
| `versionPins` | Frozen array of `{ provider, min, max, reason }` entries describing supported upstream version ranges (inclusive semver bounds). Used by preflight checks and upgrade guards. |

Optional hooks and metadata:

- `onUserProvisioned(context, member)` — create or update the upstream account
  after a member is approved/provisioned. Must be idempotent.
- `onAccessChanged(context, event)` — reconcile group/capability access from
  `{ memberId, change: 'granted' | 'revoked' | 'updated', groups, silos?,
  capabilities? }`. Must be idempotent.
- `onSiloCreated(context, silo)` — create the upstream group/workspace for a
  new silo `{ slug, name?, group }`.
- `reconcile(context)` — compare desired state (from identity/policy/config)
  with observed upstream state and return a `DriftReport`.
- `repair(context, drift)` — apply safe fixes for repairable drift items and
  return a `RepairReport`.
- `infra` — optional `{ containers?, services?, volumes?, requiredEnv? }`
  describing dependencies for operators and deployment checks.
- `runbooks` — optional array of `{ id, title, description?, url?, steps? }`
  operator links embedded in plugin reports.

`context` is:

```js
{
  orgSlug: 'example',
  pluginId: 'example',
  config: { /* scoped, read-only plugin configuration from org config/env */ }
}
```

Read configuration from `context.config` (fall back to injected factory config
only for defaults). Never read global mutable state, and never log or return
secrets in reports, errors, items or metrics. Redact tokens and connection
strings before including `details`/`message` fields.

## Lifecycle hooks

Lifecycle hooks run inside request or job execution and may be async
(`T | Promise<T>`). Rules:

- **Idempotent**: replaying a hook after a retry must converge to the same
  upstream state. Use stable identifiers (username, member id, group name) and
  treat "already exists" as success.
- **Bounded**: do not wait indefinitely on upstream network calls; use timeouts
  and fail the job so the durable queue retries with backoff.
- **Fail loudly for real errors**: throw on unexpected failures so the command
  bus records failure and the job queue retries. Expected "not configured"
  cases should be reported through health as `unknown`/`down`, not silently
  ignored.
- **No cross-plugin calls**: hooks only talk to their own upstream. Fan-out is
  orchestrated by modules/ops.

## reconcile(context)

`reconcile` observes upstream state and compares it to Commons's desired state.
It must return a `DriftReport` (never mutate upstream here):

```js
{
  status: 'ok' | 'degraded' | 'down' | 'unknown',
  inSync: true | false,
  items: [
    {
      id: 'unique-item-id',
      kind: 'missing' | 'extra' | 'mismatched' | 'unmanaged',
      resource: 'group:cap-example',
      message: 'human-readable summary without secrets',
      expected: { /* optional, serialisable */ },
      actual: { /* optional, serialisable */ },
      repairable: true | false,
    },
  ],
  summary: 'short summary',
  checkedAt: new Date().toISOString(),
  details: { /* optional, non-secret */ },
}
```

Rules:

- `inSync` is `true` **only** when the check ran successfully and `items` is
  empty (or contains only explicitly ignored/unmanaged informational entries
  that policy excludes from sync — document which). If upstream cannot be
  reached or configuration is incomplete, return `inSync: false` with
  `status: 'down'` or `'unknown'` and an explanatory item; never return
  `inSync: true` from missing data.
- `kind` meanings:
  - `missing` — desired upstream resource/access does not exist.
  - `extra` — upstream resource/access exists that Commons does not expect.
  - `mismatched` — resource exists but attributes (role, membership, group)
    differ from desired state.
  - `unmanaged` — upstream object outside Commons's management scope; report it
    for operator awareness but set `repairable: false` and do not delete it.
- Only mark an item `repairable: true` when `repair()` can converge it
  automatically without data loss or human ambiguity.
- `status` follows health semantics: `ok` when no actionable drift, `degraded`
  when drift exists but the plugin is reachable, `down` when upstream is
  unreachable, `unknown` when the state cannot be determined.
- Include a stable `id` per item so repair and operators can correlate drift
  across runs.

## repair(context, drift)

`repair` receives the `DriftReport` produced by `reconcile` (or a fresh one
when the operator triggers repair) and applies corrections. Return a
`RepairReport`:

```js
{
  pluginId: 'example',
  repaired: ['missing-group:cap-example'],
  failed: [{ id: 'mismatched-user:alice', reason: 'upstream rejected update' }],
  checkedAt: new Date().toISOString(),
}
```

Rules:

- Only act on items with `repairable: true`; skip or fail closed on `unmanaged`
  and non-repairable items. Never delete unknown upstream data as a side effect.
- Actions must be idempotent and safe to retry. "Already converged" is a
  success, not an error.
- Attempt all repairable items independently; a failure on one item is
  recorded in `failed` rather than aborting unrelated repairs. Include a
  non-secret `reason` for each failure.
- Do not return `repaired` entries you did not actually apply. The caller
  should re-run `reconcile` afterwards and verify `inSync: true` plus zero
  actionable items before declaring the incident resolved.
- `repair` must not change Commons's own source-of-truth (identity/config). If
  desired state is wrong, operators fix membership/config and then reconcile.

For Nextcloud, plugin repair may also be invoked through the upgrade/reconcile
runbook after a version upgrade; it must tolerate upstream features that are
disabled until an admin enables them.

## health(context)

`health` is called by `ops.health()`, the API `/api/healthz` endpoint, the
per-plugin status endpoint and Prometheus metric collection. Return a
`HealthReport`:

```js
{
  status: aggregateHealth(probes).status,
  probes: [
    { name: 'api-reachable', status: 'ok', latencyMs: 12 },
    { name: 'admin-credentials', status: 'degraded', message: 'read-only token' },
  ],
  total: 2,
  counts: { ok: 1, degraded: 1, down: 0, unknown: 0 },
  summary: 'example upstream reachable, admin token read-only',
  checkedAt: new Date().toISOString(),
}
```

Use `aggregateHealth(probes)` (or construct with the same precedence) from
`@commons/core`. Rules:

- Statuses are `ok`, `degraded`, `down`, `unknown`. Aggregate precedence is
  `down > degraded > unknown > ok`.
- Missing or unmeasurable data is `unknown`, never `ok`. A plugin with zero
  probes returns `unknown`. If a probe cannot run (unconfigured, timeout,
  malformed response), report `unknown` or `down` explicitly.
- Expected unreachable upstream should be represented as a `down` probe/report,
  not an exception; the app catches exceptions and treats them as `down`, but
  a structured probe gives operators useful detail.
- Keep probes fast and read-only (bounded timeout, no heavy reconcile in the
  health path). Never expose secrets or raw upstream responses.
- A degraded plugin does not necessarily make the whole platform down; the
  aggregate reports the worst status. Operators alert on `down` and `unknown`
  via `CommonsHealthDownOrUnknown`.

## versionPins and upgrade guards

`versionPins` declares the upstream versions this plugin build supports as a
frozen array of `{ provider, min, max, reason }` entries, for example:

```js
versionPins: Object.freeze([
  Object.freeze({
    provider: 'nextcloud',
    min: '33.0.0',
    max: '34.99.99',
    reason: 'ProjectHub NC 33-34 compatibility',
  }),
])
```

Each entry names one upstream `provider`, inclusive `min`/`max` semver bounds,
and a short non-secret `reason`. Keep bounds conservative and update them
together with compatibility tests.

Conventions:

- Expose `versionPins` on the plugin object so ops summaries, upgrade preflight
  and documentation can inspect them. Do not silently repair or migrate across
  a version outside the declared range.
- The Nextcloud plugin (pinned to Nextcloud `33.0.0`–`34.99.99` for ProjectHub
  33–34 compatibility) additionally exposes
  `checkUpgradeGuard(targetVersion)`. It parses the requested target version
  and returns `{ allowed: boolean, reason: string }`; it fails closed with
  `allowed: false` when the version is invalid, below `min`, or above `max`.
  The upgrade runbook calls this guard before any `occ upgrade`. Never bypass
  the guard by editing upstream version files; use an explicit, reviewed plugin
  pin update after testing and a backup/rollback plan.
- The NocoDB plugin pins NocoDB CE `0.250.0`–`0.999.999` for CE workspace API
  compatibility (no vendor enterprise-edition patches or calls).
- The mail plugin omits upgrade guards but still pins upstream mail-stack
  expectations; reply-address parsing (`parseReplyAddress`) and token building
  (`buildReplyAddress`) must reject/encode only documented formats and never
  leak signing secrets.

## Errors and observability

- Use `Error` with a clear message and optional `code`; keep messages free of
  secrets and personal data. Prefer structured `details` with redacted values.
- Do not swallow errors in hooks; throw so jobs retry and land in the
  dead-letter set after `maxAttempts`. Dead-lettered jobs are visible via
  `commons_jobs_dead_letters` and [`docs/RUNBOOKS.md`](RUNBOOKS.md).
- Drift and health results feed `commons_plugin_drift_items{plugin}` and
  `commons_health_status{status}`. Emit zero-valued series for healthy plugins
  so "no data" is distinguishable from "all clear".
- Do not add timers or background loops inside a plugin module; reconciliation
  and retries are driven by ops/jobs.

## Testing and registration

- Write `node:test` tests next to the plugin (no external deps), using local
  HTTP fixtures or injected fake clients for upstream calls. Test: healthy
  report, unreachable upstream -> `down`/`unknown`, drift detection for each
  `kind`, repair of repairable items only, idempotent replay, secret redaction,
  and version-pin/guard boundaries.
- Register the plugin by exporting the factory from `plugins/<id>/plugin.mjs`
  with the exact `create<Name>Plugin(config)` name, adding it to the API
  composition's plugin map and enabled-plugin list (defaults include `nocodb`,
  `nextcloud`, `mail`), and adding any bridge/deployment config to
  `deploy/bare-metal/README.md` and the relevant runbook.
- Keep `contractVersion` unchanged until a breaking contract change is agreed in a
  new ADR. Additive optional methods/properties are allowed within v1.

## Minimal compliant example

```js
// plugins/example/plugin.mjs
import { aggregateHealth } from '@commons/core';

export function createExamplePlugin(config = {}) {
  const baseUrl = config.baseUrl ?? process.env.EXAMPLE_URL ?? '';

  async function probe() {
    if (!baseUrl) {
      return { name: 'config', status: 'unknown', message: 'EXAMPLE_URL not set' };
    }
    try {
      const response = await fetch(new URL('/health', baseUrl), {
        signal: AbortSignal.timeout(2000),
      });
      return {
        name: 'upstream',
        status: response.ok ? 'ok' : 'down',
        message: response.ok ? undefined : `HTTP ${response.status}`,
      };
    } catch {
      return { name: 'upstream', status: 'down', message: 'unreachable' };
    }
  }

  return {
    id: 'example',
    contractVersion: 1,
    capabilities: ['members'],
    versionPins: [
      Object.freeze({ provider: 'example', min: '1.0.0', max: '1.99.99', reason: 'tested API range' }),
    ],
    async onUserProvisioned(_context, member) {
      // Call idempotent upstream create/update for member.username.
      void member;
    },
    async reconcile() {
      const probeResult = await probe();
      if (probeResult.status !== 'ok') {
        return {
          status: probeResult.status,
          inSync: false,
          items: [{ id: 'upstream', kind: 'missing', message: probeResult.message, repairable: false }],
          checkedAt: new Date().toISOString(),
        };
      }
      // Compare desired vs actual; return items with stable ids and repairable flags.
      return { status: 'ok', inSync: true, items: [], checkedAt: new Date().toISOString() };
    },
    async repair(_context, drift) {
      const repaired = [];
      const failed = [];
      for (const item of drift.items.filter((i) => i.repairable)) {
        try {
          // Apply idempotent fix for item.id.
          repaired.push(item.id);
        } catch (error) {
          failed.push({ id: item.id, reason: String(error?.message ?? 'failed') });
        }
      }
      return { pluginId: 'example', repaired, failed, checkedAt: new Date().toISOString() };
    },
    async health() {
      const report = aggregateHealth([await probe()]);
      return { ...report, checkedAt: new Date().toISOString() };
    },
  };
}
```

See [`docs/ADR-001-plugin-architecture.md`](ADR-001-plugin-architecture.md) and
[`docs/ADR-002-honest-health-and-drift.md`](ADR-002-honest-health-and-drift.md).

## Contract v2: providers and sovereignty

Version 2 keeps every v1 field and hook. It adds two required manifest
properties so a deployment can ask which implementation backs each capability
and what it depends on outside its own hardware. See ADR-003.

```js
{
  id: 'tables-native',
  contractVersion: 2,
  capabilities: ['cap-tables-read', 'cap-tables-edit'],
  provides: [{ interface: 'tables/v1', kind: 'bespoke' }],
  sovereignty: {
    runsOn: 'self-hosted',
    upstream: null,
    dataLocation: 'deployment-postgres',
    externalServices: [],
    exitPath: 'pg_dump of the commons_tables schema; CSV export per table',
  },
  // ...v1 hooks: health, reconcile, repair, onUserProvisioned, ...
}
```

### `provides`

A non-empty array of `{ interface, kind }`. `interface` is `<name>/v<major>`
(for example `tables/v1`) and appears once per plugin. `kind` is one of:

- `bespoke`: Commons's own implementation.
- `upstream-adapter`: Commons wraps an open-source upstream project.
- `hosted`: a third-party service operated by someone else.

`capabilities` keeps its v1 meaning (access-grant names such as
`cap-nocodb-edit`); `provides` says which interface the plugin implements.

### `sovereignty`

| Field | Rule |
| --- | --- |
| `runsOn` | `self-hosted`, `member-hardware`, `third-party` or `mixed`. |
| `upstream` | `null`, or `{ name, license?, project? }` for the wrapped project. Required key. |
| `dataLocation` | Optional free text, non-secret, saying where the data lives. |
| `externalServices` | Required array (may be empty). Every network dependency outside the deployment. |
| `exitPath` | Required string: how a deployment leaves this provider with its data. |

Each `externalServices` entry needs `name`, `purpose`, `dataShared` (array of
data kinds, `[]` if none), `optional` (boolean), `defaultEnabled` (boolean) and
`exitPath`. A `hosted` provider with `defaultEnabled: true` on an external
service validates with a warning: hosted services should be opt-in.

A v2 plugin without a `sovereignty` block is invalid. Declarations must be
true; list a service if the plugin can send data to it under any supported
configuration, and say in `defaultEnabled` whether it does so out of the box.

### Validation

```js
import { validatePluginManifest } from '@commons/core';

const { ok, errors, warnings } = validatePluginManifest(plugin);
```

Messages name the offending field and never include configuration values.
v1 manifests validate as before.

### Capability registry

```js
import { createCapabilityRegistry } from '@commons/core';

const registry = createCapabilityRegistry({
  plugins,
  capabilityProviders: { 'tables/v1': 'nocodb' },
});
registry.resolve('tables/v1');   // the provider plugin, or null
await registry.health();         // HealthReport, one probe per interface
registry.describe();             // plain data for status pages and the ledger
```

- With one provider for an interface no configuration is needed. With more
  than one, `capabilityProviders` must name exactly one; otherwise
  construction throws. Naming a plugin that does not provide the interface
  also throws.
- Every key of `capabilityProviders` (and each id in `required`) is a required
  interface. A required interface with no loaded provider is an `unknown`
  probe, so the aggregate cannot be `ok` (ADR-002).
- `describe()` returns `{ interfaces: [{ interface, required, provider:
  { pluginId, kind, sovereignty } | null, candidates: [pluginId] }] }`.
  It contains no secrets and survives `JSON.stringify`.
- The registry rejects any plugin whose manifest is invalid.

### Migrating a v1 plugin

1. Choose the interface id(s) the plugin implements and the `kind`.
2. Add `provides` and `sovereignty`; set `contractVersion: 2`.
3. Read the plugin's code and README and list every outside network service it
   can call, including optional ones, in `externalServices`.
4. Add a test that runs `validatePluginManifest` on the factory output.

No hook signatures change, and the ops composition needs no change for v2
plugins; it does not inspect `provides` or `sovereignty`.

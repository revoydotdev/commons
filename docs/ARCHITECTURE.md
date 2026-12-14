# Plinth architecture

Plinth is an organisation portal and integration control plane for a small
member-run collective. It composes identity, membership, directory, CMS,
durable background jobs and upstream application plugins behind one
forward-authenticated web entry point. All source is AGPL-3.0-or-later,
copyright SL Revoy / Plinth contributors.

## Three layers with inward dependencies

```text
   apps/*            modules/*          plugins/*
   (API, worker,     (membership,       (nocodb, nextcloud,
    web portal)       directory, cms,    mail, SSO bridges)
                      ops)
        \                 |                  /
         \                |                 /
          +---------------+----------------+
                          |
                          v
                     @plinth/core
             (packages/core + packages/contracts)
```

Dependencies point strictly inward:

1. **Core** (`packages/contracts`, `packages/core`) is the innermost layer.
   `@plinth/contracts` holds shared type contracts (`Plugin`, `HealthReport`,
   `DriftReport`, `MemberProfile`). `@plinth/core` provides runtime primitives:
   durable job-queue contract, command bus, identity port, health aggregation,
   policy parsing and configuration helpers. Core depends only on Node 20+
   built-ins and its own contracts; it never imports a module, plugin or app.
2. **Adapters** (`modules/*`, `plugins/*`) depend on core/contracts and on
   Node built-ins only. Modules implement domain use cases behind small
   factories (`createMembershipModule`, `createDirectoryModule`,
   `createCmsModule`, `createOpsModule`). Plugins implement upstream
   integration contracts (`createNocodbPlugin`, `createNextcloudPlugin`,
   `createMailPlugin`). Neither layer imports the other; cross-cutting
   behaviour goes through core ports injected at composition time.
3. **Composition** (`apps/*`) is the outermost layer. `apps/api` wires the
   concrete identity adapter, job queue, command bus, modules and enabled
   plugins together, and exposes the HTTP API and worker entrypoint. `apps/web`
   is the browser portal. Apps may import core, modules and plugins; nothing
   inward imports an app.

This boundary keeps domain logic testable without network services, lets
modules be combined with in-memory fakes in tests, and lets deployment swap
adapters (for example the in-memory identity adapter for the lldap/Authelia
adapter) without changing modules or plugins.

## Identity port

Authentication and directory state are behind the identity port exported from
`packages/core/src/identity.mjs`:

```js
import { createInMemoryIdentityAdapter } from '@plinth/core';

const identity = createInMemoryIdentityAdapter();
// identity:
//   authenticate(email, password) -> profile | null
//   provisionUser({ username, email, displayName, groups }) -> profile
//   setGroups(username, groups) -> profile
//   listMembers() -> profile[]
//   health() -> HealthReport
```

The returned profile carries id, username, email, displayName, groups, and the
role/silos/capabilities parsed from group naming conventions by the policy
module. The portal never stores production passwords: in production the
forward-auth proxy verifies members with Authelia against lldap, and Plinth
receives verified identity headers plus the identity adapter for provisioning
and group updates. The in-memory adapter is for tests and local development;
`setPassword`/`setHealthy` are test helpers, not part of the production port.
`health()` reports `unknown` if the adapter cannot determine its status.

## Durable jobs

Long-running and retryable side effects (provisioning fan-out, plugin
reconciliation, mail processing) are represented as jobs, not inline HTTP work.
`packages/core/src/jobs.mjs` exports `createJobQueue()` with the contract:

```js
const jobs = createJobQueue({ maxAttempts, leaseTtlMs, retryDelayMs });
jobs.enqueue(type, payload, { idempotencyKey, maxAttempts, delayMs });
jobs.leaseNext(workerId);
jobs.ack(jobId);
jobs.fail(jobId, error);
jobs.stats();
jobs.listJobs(filter);
jobs.deadLetters();
```

Job lifecycle is `pending -> leased -> completed`, or a failed/expired leased
job returns to `pending` until `attempts >= maxAttempts`, then becomes `dead`
and appears in `deadLetters()`. Lease expiry consumes an attempt, so a crashed
worker cannot retry forever. Supplying an `idempotencyKey` deduplicates live or
completed work; dead jobs are not silently resurrected by the same key.

The worker entrypoint (`apps/api/src/worker.mjs`) leases jobs, runs handlers,
acks successes and fails errors, with graceful `SIGTERM`/`SIGINT` shutdown.
The API and worker share the queue contract; the in-memory implementation in
core is the reference kernel for tests and demos, and production deployments
provide a durable backing store implementing the same contract. Operators
monitor pending/leased/dead counts, dead-letter entries and worker liveness via
`/api/metrics` and the alert rules in `deploy/monitoring/alerts.yml`.

## Command bus and audit trail

`packages/core/src/commands.mjs` exports `createCommandBus()` returning
`execute({ idempotencyKey, type, actor, payload }, handler)` and `auditLog()`.
Handlers run at most once per idempotency key; replays return the cached result
and append a deduplicated audit entry instead of repeating side effects.
Membership approvals and CMS draft/publish operations go through the command
bus so every mutation is attributable and replay-safe.

## Modules

- **membership** (`modules/membership/server.mjs`): application intake,
  approval, identity provisioning through the port, job hand-off and audit.
  Export: `createMembershipModule({ identity, jobs, commands })` returning
  `apply`, `approve`, `listApplications`, `listMembers`.
- **directory** (`modules/directory/server.mjs`): capability-aware profile
  search across silos. Export: `createDirectoryModule({ config, identity })`
  returning `search`, `getProfile`.
- **cms** (`modules/cms/server.mjs`): revisioned content blocks with draft,
  publish and revision history. Export: `createCmsModule({ commands })`
  returning `listBlocks`, `saveDraft`, `publish`, `revisions`.
- **ops** (`modules/ops/server.mjs`): health aggregation, reconciliation and
  operator reporting. Export: `createOpsModule({ jobs, commands, plugins,
  identity })` returning `health`, `reconcileAll`, `metricsPrometheus`,
  `summary`.

## Plugins and upstream integrations

Plugins are versioned adapters (`contractVersion: 1`) with declared
capabilities and identity hooks (user provisioned, access changed, silo
created). They implement reconciliation (`reconcile`), targeted repair
(`repair`) and honest health probes (`health`), and declare upstream
compatibility via `versionPins`. The shipped adapters are NocoDB, Nextcloud
and mail. NocoDB and other services without native OIDC use small Node SSO
bridges behind nginx forward-auth; those bridges derive deterministic upstream
sessions and bind cookies to the authenticated identity. See
[`docs/PLUGIN-CONTRACT.md`](PLUGIN-CONTRACT.md).

## Health, drift and observability

Health is aggregated from identity, each enabled plugin and ops probes using
`aggregateHealth()` in `packages/core/src/health.mjs`. Statuses are `ok`,
`degraded`, `down` and `unknown`, with precedence `down > degraded > unknown >
ok`. An empty probe set is `unknown`, never `ok`; a probe that cannot report is
recorded as `unknown` or `down`. Drift reports only say `inSync: true` when
reconciliation actually observed matching state. This is the subject of
[`docs/ADR-002-honest-health-and-drift.md`](ADR-002-honest-health-and-drift.md).

Observability surface:

- `GET /api/healthz` — aggregate health JSON; HTTP 200 only for `ok`, 503
  otherwise.
- `GET /api/metrics` — Prometheus text exposition, scraped directly by
  Prometheus and blocked from the public nginx vhost.
- `GET /api/ops/summary`, `GET /api/ops/reconcile` — operator summary and
  reconciliation trigger.
- `GET /api/plugins/:id/status` — per-plugin health report.

Canonical Prometheus series consumed by the bundled alert rules:
`plinth_health_status{status="ok|degraded|down|unknown"}`,
`plinth_jobs_dead_letters`, `plinth_plugin_drift_items{plugin}`,
`plinth_job_worker_last_seen_timestamp_seconds{worker}` and `plinth_up`.

## ProjectHub Nextcloud app

`nextcloud/projecthub` is a standalone Nextcloud app (PHP backend targeting
Nextcloud 33–34, Vue 3/Vite frontend, `projecthub` app id). It provides a
Basecamp-style member home page and project group workspaces backed by
Nextcloud Collectives, with optional Deck, Talk and Calendar resources. It is
installed into Nextcloud as a custom app and is not part of the Node dependency
graph: it is a peer integration surface that talks to the portal over an
HMAC-signed loopback membership API and reads group membership from
Nextcloud/LDAP. Configuration defaults are neutral (`example.org`); no
organisation URL, logo, taxonomy or member list is baked in. Its supported
Nextcloud major range is pinned for the Nextcloud plugin's upgrade guard; see
[`docs/RUNBOOKS.md`](RUNBOOKS.md).

## Deployment topology

```text
browser -> nginx (TLS, forward-auth to Authelia /api/authz/auth-request)
             |-- verified identity headers --> Plinth API :5000
             |-- plugin/SSO bridge vhosts ----> upstream apps
Plinth API  -- creates jobs --> queue contract <-- leased by worker(s)
Plinth ops  -- reconciles ---> plugins --> upstream apps
Prometheus  -- scrapes ------> plinth-api:5000/api/metrics --> alerts
```

Bare-metal units and the nginx template live in `deploy/bare-metal`; monitoring
configuration lives in `deploy/monitoring`. The local demo stack lives in
`deploy/compose`. See [`deploy/bare-metal/README.md`](../deploy/bare-metal/README.md)
and [`docs/RUNBOOKS.md`](RUNBOOKS.md).

## Related decisions and guides

- [`docs/ADR-001-plugin-architecture.md`](ADR-001-plugin-architecture.md)
- [`docs/ADR-002-honest-health-and-drift.md`](ADR-002-honest-health-and-drift.md)
- [`docs/PLUGIN-CONTRACT.md`](PLUGIN-CONTRACT.md)
- [`docs/RUNBOOKS.md`](RUNBOOKS.md)

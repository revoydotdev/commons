# Commons architecture

Commons is an organisation portal and integration control plane for a small
member-run collective. It composes identity, membership, directory, CMS,
durable background jobs and upstream application plugins behind one
forward-authenticated web entry point. All source is AGPL-3.0-or-later,
copyright SL Revoy / Commons contributors.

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
                     @commons/core
             (packages/core + packages/contracts)
```

Dependencies point strictly inward:

1. **Core** (`packages/contracts`, `packages/core`) is the innermost layer.
   `@commons/contracts` holds shared type contracts (`Plugin`, `HealthReport`,
   `DriftReport`, `MemberProfile`). `@commons/core` provides runtime primitives:
   durable job-queue contract, command bus, identity port, health aggregation,
   policy parsing and configuration helpers. Core depends only on Node 20+
   built-ins and its own contracts; it never imports a module, plugin or app.
2. **Adapters** (`modules/*`, `plugins/*`) depend on core/contracts and on
   Node built-ins only. Modules implement domain use cases behind small
   factories (`createMembershipModule`, `createDirectoryModule`,
   `createCmsModule`, `createOpsModule`). Plugins implement upstream
   integration contracts (`createNocodbPlugin`, `createNextcloudPlugin`,
   `createMailPlugin`, and the forum, learning, tables and compute plugins). Neither layer imports the other; cross-cutting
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
import { createInMemoryIdentityAdapter } from '@commons/core';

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
module. The portal never stores production passwords. Members sign in either
through Authelia (nginx forward-auth, then Commons reads verified `Remote-*`
headers from a configured trusted proxy only) or through `POST /api/auth/login`,
which checks the identity adapter (lldap) and issues the three-cookie session
(`<slug>.sid` access JWT, `<slug>.refresh`, `<slug>.csrf`). The API composes both in
`apps/api/src/sessions.mjs`; `docs/GATEWAY.md` lists the order and the CSRF rules. The in-memory adapter is for tests and local development;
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

Plugins are versioned adapters (`contractVersion: 1` today; v2 is described
under "Capabilities and providers" above) with declared
capabilities and identity hooks (user provisioned, access changed, silo
created). They implement reconciliation (`reconcile`), targeted repair
(`repair`) and honest health probes (`health`), and declare upstream
compatibility via `versionPins`. The adapters are NocoDB, Nextcloud,
mail, forum (Lemmy) and learning (Moodle). NocoDB and other services without native OIDC use small Node SSO
bridges behind nginx forward-auth; those bridges derive deterministic upstream
sessions and bind cookies to the authenticated identity. See
[`docs/PLUGIN-CONTRACT.md`](PLUGIN-CONTRACT.md).

## Capabilities and providers

A capability is an interface the network needs: tables, files, projects,
chat and calls, mail, AI inference. A deployment picks one provider per
interface. Providers come in three kinds:

| Kind | Meaning | Examples |
| --- | --- | --- |
| `upstream-adapter` | wraps an open-source upstream | NocoDB, Nextcloud, Stalwart, Lemmy |
| `bespoke` | Commons's own native implementation | `tables-native` (first) |
| `hosted` | a third-party service; always declared, never the default | OpenRouter, MiniMax, Mailgun |

Contract v2 (`contractVersion: 2`) adds three fields to the v1 plugin shape;
all v1 fields and hooks stay valid, so v1 plugins keep loading:

```js
provides: [{ interface: 'tables/v1', kind: 'bespoke' }],
sovereignty: {
  runsOn: 'self-hosted',   // self-hosted | member-hardware | third-party | mixed
  upstream: null,          // or { name, license, project }
  dataLocation: 'deployment-postgres',
  externalServices: [{ name, purpose, dataShared, optional, defaultEnabled, exitPath }],
  exitPath: 'pg_dump of the provider schema; CSV export per table',
},
```

Interface ids are `<name>/v<major>`. Each interface is defined next to its
first provider as a conformance suite (`plugins/<x>/interface.mjs` and
`conformance.mjs`), not in a central registry, so a second provider proves
itself by passing the same suite. Core only does resolution: deployment config
maps `capabilityProviders: { 'tables/v1': 'tables-native' }`, core rejects two
providers for one interface, and a missing provider is reported as `unknown`
health, never `ok` (ADR-002).

Status: contract v2, the registry and the native tables provider are built and
wired into `apps/api` (the registry is built from the enabled plugins and
`capabilityProviders`, feeds `/api/healthz` and the sovereignty report), with
tests; none of this has run in production. The API also accepts
`capabilityProviders` in the org config, validated at startup. A provider named
there that is not enabled, or a second provider for one interface with no choice
made, stops startup instead of being guessed.

## Gateway, interfaces, providers and link modules

`POST /graphql` is the one typed entry point to every enabled capability
(`apps/api/src/routes-graphql.mjs`, `packages/gateway`; use and configuration
in [`GATEWAY.md`](GATEWAY.md), reasoning in
[`ADR-004`](ADR-004-unified-gateway.md)).

```text
request
  |  cookie <slug>.sid | forward-auth headers (trusted proxy only) | bearer JWT | bearer static token
  v
apps/api/src/sessions.mjs   -> viewer { id, displayName, groups } | anonymous | 401
  v
packages/gateway            -> schema built once at startup; depth/cost limits;
  |                            per-field access from the viewer's groups; CSRF check on cookie mutations
  v
capability registry         -> interface id -> the one resolved provider
  v
provider (plugin)           -> tables-native | NocoDB | Nextcloud adapter | Moodle | Lemmy | ...
```

Three kinds of module cooperate:

- **Interface.** `plugins/<x>/interface.mjs` defines a contract such as
  `files/v1`, with `conformance.mjs` as the provider-agnostic test suite. The
  interfaces today: `tables/v1`, `files/v1`, `projects/v1`, `calendar/v1`,
  `chat/v1`, `mail/v1`, `forum/v1`, `learning/v1`, `ai-inference/v1`.
- **Provider.** A plugin that declares `provides: [{ interface, kind }]` and
  passes the suite. One plugin may provide several interfaces (the Nextcloud
  plugin provides four through `plugins/nextcloud/adapters`). Kinds are
  `bespoke`, `upstream-adapter` and `hosted`.
- **Schema module and link module.** Each provider directory may hold a
  `graphql.mjs` that adds types for its own interface, and a link module
  (`graphql-links.mjs`) may add a field that spans two interfaces, for example
  a project's forum community (the mechanism exists and is tested; no
  shipped plugin has a link module yet). A schema module may extend only its own types.
  A link module loads only when every interface it requires is enabled.

An interface with no provider contributes no types and no fields, so the schema
is also the list of what a deployment runs; `gateway.describe()` reports what
was skipped and why. Anonymous callers can read only the `capabilities` and
`sovereignty` fields. Group claims come from the access JWT, so a group change
reaches the gateway at the next token refresh (15 minutes at most).

## AI inference and the compute pool

Inference capabilities (`ai-captions`, `ai-translation`, `ai-transcription`)
are served by a router that schedules across nodes. The shipped router
(`plugins/live-whisper`) forwards speaker audio to one GPU upstream and falls
back to a hosted API; the compute pool generalises that to many nodes.

```text
Talk call -> live_transcription ExApp -> router (on the hub)
                                           |  1. owned nodes, least loaded
                                           |  2. hosted fallback, only if the
                                           |     group's policy allows it
        member GPU node  ---outbound--->   |  registers, heartbeats, advertises
        member GPU node  ---outbound--->   |  models and capacity
        hub mini-PC node ---outbound--->   |
                                           v
                              NLLB sidecar (translation)
```

- **Nodes register outbound.** A member's machine opens a connection to the
  router and keeps it open. No inbound port is needed on a home network, and a
  node that goes away is dropped from the pool when its heartbeat stops.
- **Owned first.** The scheduler considers nodes whose hardware is owned by a
  member or the organisation before any hosted provider. A stream whose node
  drops moves to another node, and only then, if the policy allows, to a
  hosted API.
- **Policy is per grant.** Whether hosted fallback is permitted comes from the
  group's grant (`hardwarePolicy`: `owned-only` or `allow-hosted-fallback`,
  default `owned-only`); see [`GOVERNANCE.md`](../GOVERNANCE.md).

Status: GPU-node-plus-hosted-fallback routing and the NLLB sidecar are shipped.
The multi-node pool (`plugins/compute`) is built and mounted by `apps/api`, with
an end-to-end test (`apps/api/test/e2e-compute-tables.test.mjs`); it has not run
in production and the live-caption router does not use it yet.

Mounting and authentication in `apps/api`:

- `POST /node/<op>` (node agents): `Authorization: Bearer <per-node token>`. Each
  token belongs to one node id; a body naming another node is refused (403).
  Tokens come from `COMMONS_COMPUTE_NODE_TOKENS[_FILE]` (JSON `{nodeId: token}`),
  never from the org config, and are compared in constant time. No tokens
  configured means no node can register.
- `/api/compute/lookup|warm|report-stream|nodes|capacity` (pool callers):
  `Authorization: Bearer <service token>` from `COMMONS_COMPUTE_SERVICE_TOKEN[_FILE]`.
  A bearer token was chosen over a loopback-only rule because the API normally sits
  behind a reverse proxy, which makes every request look like loopback. With no
  token set the routes answer 503.
- AI grants are held by `createAiGovernance` (default off, owned-only) and changed
  through `GET|PUT /api/admin/ai-grants` and `GET /api/admin/ai-grants/audit`,
  guarded by `COMMONS_ADMIN_TOKEN[_FILE]`. Grants and their audit log are in memory
  and are lost on restart; persisting them is not done. Hosted fallback cannot be
  switched on through config yet, so `allow-hosted-fallback` has no effect.

## Sovereignty ledger data flow

```text
provider runs inference
   -> usageSink.record(event)          (no-op if no sink is configured)
   -> ledger ingest: validate against an allowlisted schema
   -> aggregates by capability, model, hardwareOwner, period
   -> dashboard / API (operators; public view is opt-in)
```

An event is exactly: `type`, `capability`, `model`, `providerId`, `nodeId`,
`hardwareOwner` (`member`, `organisation`, `third-party`, `unknown`),
`startedAt`, `durationMs`, `ok`. It carries no member identifiers, audio or
text; the ingest rejects fields outside the allowlist. The ledger joins events
with each provider's declared `sovereignty` block to compute the share served
on owned hardware and to flag where observed use contradicts the declaration.
Unknown owners count against the share, and an empty period reads "no data".
User-facing explanation: [`SOVEREIGNTY.md`](SOVEREIGNTY.md). Status: built and
wired (`app.ctx.usageLedger` receives the compute plugin's events; `/api/sovereignty`
reads the registry's selected providers); not yet in production. The ledger is in
memory.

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
`commons_health_status{status="ok|degraded|down|unknown"}`,
`commons_jobs_dead_letters`, `commons_plugin_drift_items{plugin}`,
`commons_job_worker_last_seen_timestamp_seconds{worker}` and `commons_up`.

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

## Installer flow

The installer (`installer/`) applies the same "enable only what you want"
model to a host. [`installer/README.md`](../installer/README.md) and
[`installer/commons_setup/README.md`](../installer/commons_setup/README.md) have
the detail.

```text
plugin manifests + installer/catalog-overrides.json
        |  node installer/build-catalog.mjs
        v
installer/catalog.json   (components: interfaces, kinds, packages, containers,
        |                 units, ports, secrets, sovereignty facts)
        |  selection: checklist | --select | --gui | /etc/commons/selection.json
        v
resolve(catalog, selection) -> Plan   (pure: dependency closure, conflicts,
        |                              capability_providers, secrets to generate)
        v
apply_plan(plan, executor)   (preflight, secrets, packages, postgres, containers,
                              render config, services, migrations, app, nginx,
                              first admin; each step skipped if already done)
```

- The catalog is generated from the plugin manifests, so a plugin that declares
  an interface shows up as a choice, and the resolved plan writes
  `capabilityProviders` into the org config. Two components providing one
  interface, or claiming one port, are refused.
- `commons-setup` runs on an existing Arch host (terminal checklist, flags, or
  `--gui` on 127.0.0.1). `commons-install` partitions a blank disk with
  archinstall 4.5, writes `/etc/commons/selection.json` and installs a
  `commons-firstboot.service` oneshot that runs `commons-setup --config
  /etc/commons/selection.json --yes` on first boot, retrying until it succeeds.
- Status: the resolver and apply steps are tested with a fake executor. No real
  install has run, no ISO has been built, and the first-boot unit has not run
  on a real boot.

## Deployment topology

```text
browser -> nginx (TLS, forward-auth to Authelia /api/authz/auth-request)
             |-- verified identity headers --> Commons API :5000 (trusted proxy only)
             |-- plugin/SSO bridge vhosts ----> upstream apps
Commons API  -- creates jobs --> queue contract <-- leased by worker(s)
Commons ops  -- reconciles ---> plugins --> upstream apps
Prometheus  -- scrapes ------> commons-api:5000/api/metrics --> alerts
```

Bare-metal units and the nginx template live in `deploy/bare-metal`; monitoring
configuration lives in `deploy/monitoring`. The local demo stack lives in
`deploy/compose`. See [`deploy/bare-metal/README.md`](../deploy/bare-metal/README.md)
and [`docs/RUNBOOKS.md`](RUNBOOKS.md).

## Related decisions and guides

- [`docs/ADR-001-plugin-architecture.md`](ADR-001-plugin-architecture.md)
- [`docs/ADR-002-honest-health-and-drift.md`](ADR-002-honest-health-and-drift.md)
- [`docs/ADR-003-capability-providers.md`](ADR-003-capability-providers.md)
- [`docs/ADR-004-unified-gateway.md`](ADR-004-unified-gateway.md)
- [`docs/GATEWAY.md`](GATEWAY.md)
- [`docs/PLUGIN-CONTRACT.md`](PLUGIN-CONTRACT.md)
- [`docs/BESPOKE-NEXTCLOUD.md`](BESPOKE-NEXTCLOUD.md), [`docs/BESPOKE-LEARNING.md`](BESPOKE-LEARNING.md), [`docs/BESPOKE-FORUM.md`](BESPOKE-FORUM.md)
- [`installer/README.md`](../installer/README.md)
- [`docs/SOVEREIGNTY.md`](SOVEREIGNTY.md)
- [`docs/RUNBOOKS.md`](RUNBOOKS.md)

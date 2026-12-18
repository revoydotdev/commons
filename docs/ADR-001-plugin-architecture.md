# ADR-001: Plugin architecture

- **Status:** Accepted
- **Scope:** `plugins/*`, `packages/core`, `modules/ops`
- **License:** AGPL-3.0-or-later, copyright SL Revoy / Commons contributors

## Context

Commons coordinates several upstream applications (NocoDB, Nextcloud, mail and
services without native OIDC/SSO) for a member-run collective. Each upstream
has different APIs, provisioning flows, group models, version cadences and
failure modes. Early integration logic tended to leak into request handlers and
deployment scripts, which made it hard to test without live services, unsafe to
upgrade one upstream independently, and impossible to tell whether a
reconciliation had actually succeeded.

We need a boundary that:

- keeps upstream quirks out of domain modules (membership, directory, cms,
  ops) and away from the HTTP layer;
- allows an integration to be enabled, disabled or version-pinned per
  deployment without changing domain code;
- makes drift and health observable and testable against fakes;
- supports applications that lack OIDC through small, auditable SSO bridges;
- respects the inward-dependency rule: `plugins/*`, `modules/*` and `apps/*`
  depend on `@commons/core`; core depends on none of them.

## Decision

Adopt a versioned, in-process plugin contract (`contractVersion: 1`), with one
ESM module per integration exposing `create<Name>Plugin(config)`.

1. **Contract shape.** Each plugin declares a stable `id`, `capabilities`,
   `versionPins`, and a required `health(context)` method. Optional hooks cover
   lifecycle events (`onUserProvisioned`, `onAccessChanged`, `onSiloCreated`)
   and operator workflows (`reconcile`, `repair`). The full shape is documented
   in [`docs/PLUGIN-CONTRACT.md`](PLUGIN-CONTRACT.md) and typed in
   `packages/core/src/plugin.d.ts` and `packages/contracts`.
2. **Inward dependencies.** Plugins depend only on `@commons/core` contracts and
   Node 20+ built-ins. Plugins never import modules, apps or each other, and
   contain no external npm dependencies. Apps compose concrete plugins and
   inject scoped `PluginContext` (`orgSlug`, `pluginId`, `config`).
3. **Lifecycle hooks are idempotent.** Provisioning and access hooks must be
   safe to replay after a job retry, using stable identities and treating
   "already exists" as success. Failures throw so the durable job queue retries
   and eventually dead-letters poisoned work.
4. **Reconciliation and repair are separated.** `reconcile` is read-only and
   returns a `DriftReport` with stable item ids and `repairable` flags.
   `repair` receives that report and applies only safe, idempotent fixes to
   repairable items, reporting per-item success/failure. Unmanaged upstream
   objects are reported, never deleted automatically.
5. **Health is honest and versioned.** Each plugin reports structured probes
   using the shared `ok`/`degraded`/`down`/`unknown` vocabulary. Missing or
   unmeasurable information is `unknown`, never `ok`. Upstream compatibility is
   expressed in `versionPins`, a frozen array of
   `{ provider, min, max, reason }` ranges; the Nextcloud plugin additionally
   exposes `checkUpgradeGuard(targetVersion)` returning `{ allowed, reason }`
   to block unsupported upgrades before `occ upgrade`.
6. **SSO bridges for OIDC-less apps.** Upstreams without native OIDC/SSO are
   fronted by small zero-dependency bridges behind nginx forward-auth. Bridges
   derive upstream sessions from verified identity headers and bind session
   cookies to the current identity; they are deployment-adjacent adapters, not
   part of the core runtime.
7. **ProjectHub stays a Nextcloud app.** The ProjectHub workspace is a native
   Nextcloud app (PHP/Vue, Collectives-backed) installed in Nextcloud, coupled
   to the portal through an HMAC-signed loopback API. It is not embedded in the
   Node portal process and its compatibility is tracked by `versionPins`.

## Consequences

### Positive

- Domain modules and the ops module can be tested with in-memory identity,
  queue and fake plugins; plugin contracts can be verified without containers.
- A deployment can enable only needed plugins and reject unknown contract
  versions at composition time.
- Operators get consistent drift reports, repair results and health probes
  across every upstream, feeding the same metrics and alerts.
- Upstream upgrades are gated by declared pins and an explicit guard, reducing
  silent breakage of ProjectHub and group mappings.
- The dependency graph stays acyclic and small; core remains portable and
  dependency-free.

### Negative / trade-offs

- Every integration must implement bounded timeouts, redaction and idempotent
  hooks; this is more work than ad-hoc scripts.
- In-process plugins share the API/worker runtime, so a blocking plugin call
  or memory leak can affect the process; timeouts and code review are required.
- Version pins require maintenance when upstreams release compatible versions.
- SSO bridges duplicate a small amount of session logic per OIDC-less app;
  they should be removed when an upstream ships first-class OIDC.

## Alternatives considered

1. **Monolithic integration code in API handlers.** Fast initially, but couples
   domain logic to upstream details, cannot be tested offline, and makes it
   impossible to enforce drift/health contracts consistently. Rejected.
2. **Out-of-process plugin sidecars over RPC/HTTP.** Gives crash isolation but
   adds deployment complexity, new network trust boundaries and versioned wire
   protocols for every integration. The in-process ESM contract is sufficient
   for the current scale; a sidecar can still implement the same hooks behind a
   thin adapter later if isolation needs grow. Deferred.
3. **Dynamic runtime plugin loading from arbitrary directories.** Offers
   extensibility but weakens supply-chain review and contract validation.
   Plugins are statically listed at composition time instead. Rejected for v1.
4. **Automatic repair of every drift.** Risks deleting unmanaged data or
   masking policy errors. Explicit `repairable` flags and operator-visible
   reports are required. Rejected; see
   [`docs/ADR-002-honest-health-and-drift.md`](ADR-002-honest-health-and-drift.md).

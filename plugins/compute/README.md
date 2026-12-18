# compute: AI inference from hardware the network owns

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Provider of `ai-inference/v1` (contract v2, `kind: 'bespoke'`). Jobs run on member and organisation
machines that register with the pool. A hosted API is used only when a group's grant says
`allow-hosted-fallback` and the deployment has switched a hosted provider on.

| File | Purpose |
| --- | --- |
| `interface.mjs`, `conformance.mjs` | The interface and a suite any provider can run (`registerConformance(test, makeFixture)`). |
| `plugin.mjs` | `createComputePlugin(config)`: contract v2 object, sovereignty block, honest `health()`. |
| `pool.mjs` | Scheduler, grant check, hosted-fallback policy, usage events. |
| `registry.mjs` | Node leases, heartbeats, availability windows. Expired nodes stay listed. |
| `scheduler.mjs` | Ranking: warm model, least loaded, then owner preference. |
| `transport.mjs`, `rpc.mjs` | Long-poll transport; node-facing and caller-facing operations as plain functions. |
| `node-agent/` | The program a member runs. Read its README first. |

## Behaviour that matters

- Nodes dial in. No inbound port is ever needed on member hardware.
- `owned-only` (the default for every grant) never reaches a hosted API. When no owned node can take the
  job the result is `no-owned-capacity` with a reason.
- A group without the grant gets `denied`. A grants backend that errors also denies.
- One usage event per job that actually ran, shape per the shared design. Refusals (`denied`,
  `no-owned-capacity` with no attempt) run nothing and emit nothing. A job that failed on an owned node
  emits one event with `ok: false`. Events never carry member ids, audio, text or `payloadRef`.
- `health()` is `unknown` with zero registered nodes, `degraded` when nodes exist but none are available,
  `ok` only when owned capacity is available and a usage sink is configured.
- The registry is in memory. After a restart nodes re-register on their next heartbeat.

## Mounting

Put `plugin.nodeRpc.handle(op, body)` behind `POST /node/<op>` (register, heartbeat, poll, result,
deregister) and `plugin.serviceRpc.handle(op, body)` behind the pool's authenticated caller endpoints
(`/lookup`, `/warm`, `/report-stream`). Config: `enrollmentTokens` (or `authenticateNode`), `grants`,
`usageSink`, `hosted: { enabled, run }`, `ownerPreference`, `requiredCapabilities`. The HTTP wiring and
the grants adapter belong to the app and the ledger.

Tests: `node --test plugins/compute/*.test.mjs`.

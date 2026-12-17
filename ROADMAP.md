# Plinth Roadmap

Plinth is pre-1.0. This is a twelve-month plan, four quarters starting June
2027. The goal for the year: a member network can run its tables, projects and
AI on hardware it owns, can measure how true that is, and three or more
organisations other than the original one do so.

Each quarter lists a concrete deliverable and how we would verify it. Anything
not met is reported as not met. Status of what exists today is in the
[README](README.md#status); what is already built and what is known to be
open are in the two sections after the table.

| Quarter | Months | Deliverable |
| --- | --- | --- |
| Q1 | Jun-Aug 2027 | Contract v2 and capability registry; bespoke tables provider and NocoDB importer |
| Q2 | Sep-Nov 2027 | Compute pool across member GPUs; live translated captions |
| Q3 | Dec 2027-Feb 2028 | Sovereignty ledger and public dashboard; group-governed AI |
| Q4 | Mar-May 2028 | Projects/files decomposition decisions and first bespoke provider; Talk upstreaming; outside deployments |

Work overlaps across quarters; the quarter is when the deliverable is due.

## Done so far

Built and tested in this repository (against fakes or in-process fixtures where
an upstream is involved); none of it has run in production. Status per piece is
in the [README](README.md#status).

- Plugin contract v2, capability registry, `tables-native` and the NocoDB importer (Q1 deliverable, code complete; the realistic-size import check is still open).
- Compute pool, sovereignty ledger and group-governed AI grants (Q2/Q3 code; see open items below).
- Interfaces `files/v1`, `projects/v1`, `calendar/v1`, `chat/v1` with Nextcloud adapters (`plugins/nextcloud/adapters`), `mail/v1` with a Stalwart/Mailgun adapter, `forum/v1` with a Lemmy adapter (`plugins/forum`, design note `docs/BESPOKE-FORUM.md`), `learning/v1` with a Moodle adapter (`plugins/learning`, design note `docs/BESPOKE-LEARNING.md`). Each has a conformance suite and a gateway schema module. All adapters are tested against fakes only.
- Unified GraphQL gateway (`packages/gateway`, `apps/api/src/routes-graphql.mjs`, [`docs/GATEWAY.md`](docs/GATEWAY.md), [ADR-004](docs/ADR-004-unified-gateway.md)).
- Portal sign-in composed into the API: cookie session, trusted-proxy forward-auth, bearer tokens (`apps/api/src/sessions.mjs`).
- Installer: `plinth-setup` (shell and `--gui`), `plinth-install` (archinstall 4.5), minimal ISO profile, catalog generated from plugin manifests ([`installer/README.md`](installer/README.md)).
- `deploy/compose` builds a `plinth-api` image and requires `PLINTH_SESSION_SECRET`.

## Open items from the integration work

These were reported while building the items above. Each is a known gap, not
a plan with a date.

**Governance and AI**

- AI grants and their audit log are held in memory and lost on restart.
- `allow-hosted-fallback` cannot be switched on through config yet, so it has no effect.
- The live-caption router (`plugins/live-whisper`) does not use the compute pool.
- Compute jobs can be submitted over HTTP only through the GraphQL gateway (`computeSubmitJob`, gated by the group's `ai-*` grant). There is no plain REST submit route under `/api/compute/`, and job payloads are references (`payloadRef`): nothing yet stores or serves the audio or text a reference points to.
- Health double-counts: `/api/healthz` includes both the registry's probe and the plugin's own probe for the same provider.
- JWT group claims are frozen for the 15-minute token life, so a group change shows up in the gateway only after the next refresh.

**Adapters**

- The Nextcloud, Moodle, Lemmy and JMAP/Mailgun adapters have not been run against a live upstream. Each plugin README lists the specific unverified behaviours.
- The Nextcloud adapter refuses `chat/v1` posts and `files/v1` writes. It uses one service account, so writes would not be attributed to the member. Fixing this needs per-member credentials or delegated tokens.
- The installer does not wire Nextcloud `user_oidc` to Authelia, so Nextcloud sign-in after an install needs manual configuration.
- `plugins/live-whisper` and `plugins/nllb` have no installer manifest, so the installer cannot offer them.

**Installer and deployment**

- No real install has been run and no ISO has been built. The releng package removals in `installer/iso/packages.x86_64` were written without an archiso to diff against and are unverified.
- `deploy/bare-metal/nginx/cloud.conf.tmpl` assumes php-fpm; the installer uses its own proxy template.
- The Authelia template's LDAP bind DN looks wrong for lldap and needs checking against a running lldap.
- The Stalwart template hard-codes a Let's Encrypt certificate path.

## Q1 (Jun-Aug 2027): contract v2, capability registry, bespoke tables

**Deliverable.**

- Plugin contract v2: providers declare the interface they provide
  (`tables/v1`), their kind (`bespoke`, `upstream-adapter`, `hosted`) and a
  `sovereignty` block (where it runs, upstream, data location, every external
  service and whether it is on by default, exit path). v1 plugins keep loading.
- A capability registry in core that resolves interface to provider per
  deployment, rejects two providers for one interface, and reports a missing
  provider as `unknown` health.
- `tables-native`: a bespoke tables provider on the deployment's own Postgres,
  with a conformance suite for `tables/v1`, and an importer that reads a
  NocoDB base (schema, rows, relations, attachments metadata) into it.
  The NocoDB adapter passes the same suite, so both are interchangeable.

**Verification.**

- The `tables/v1` conformance suite passes against both providers in CI.
- The importer round-trips a synthetic NocoDB base and a base of realistic size
  from the source network (record counts and checksums match; the dataset
  itself stays private and only the report is published).
- A v1 plugin loads unmodified under the v2 registry (regression test).
- A deployment with the provider unset shows `unknown`, not `ok`.

## Q2 (Sep-Nov 2027): compute pool and live translated captions

**Deliverable.**

- A compute pool: members' and hubs' GPU machines register with the router
  over an outbound connection (no inbound ports opened on a member's home
  network), advertise models and capacity, and the router schedules owned
  nodes first. A hosted fallback exists only when the group's policy allows it.
- Live translated captions in Talk: transcription feeds the NLLB sidecar, and
  each participant can choose a caption language.
- Usage events from the router and sidecar in the ledger's event shape.

**Verification.**

- Scheduler tests: owned node preferred over hosted; a node dropping mid-call
  does not end the stream; a node that registers late is picked up.
- A staged call with at least three nodes on different home connections,
  including one forced to fail, with measured caption latency published.
- Caption quality checked by speakers of each language in the pilot
  (<!-- FILL: languages used in the pilot -->) in a documented review, not a
  single benchmark number.
- With hosted fallback disabled, a call with no node available shows captions
  as unavailable rather than silently using a hosted API.

## Q3 (Dec 2027-Feb 2028): sovereignty ledger, dashboard, governed AI

**Deliverable.**

- Ledger: ingests usage events, stores aggregates only, computes the share of
  capability time served on owned hardware with the rules in
  [`docs/SOVEREIGNTY.md`](docs/SOVEREIGNTY.md) (unknown is not sovereign; no
  data is not good news; declared versus observed mismatches flagged).
- Public dashboard publishing the same figures operators see, for the source
  network and for any deployment that opts in.
- Group-governed AI: `ai-captions`, `ai-translation`, `ai-transcription` and
  `ai-transcript-retention` as per-group grants, default off, with a
  `hardwarePolicy` of `owned-only` or `allow-hosted-fallback`; providers check
  the grant before inference.

**Verification.**

- Ledger tests with fixtures covering unknown owners, empty periods and
  mismatched declarations, each asserting the non-flattering outcome.
- A test that events contain no member identifier, audio or text (schema
  allowlist, not a denylist).
- A provider run without a grant is refused, and the refusal is visible in the
  group's audit trail.
- The dashboard is rebuilt from raw events by a script anyone can run, and its
  numbers match.

## Q4 (Mar-May 2028): projects and files, Talk upstreaming, outside deployments

**Deliverable.**

- **A per-capability decision on Nextcloud.** Nextcloud is a good tool for some
  jobs. For each of files, projects (Collectives, Deck), calendar, calls and
  office editing we write a short decision record: keep, wrap, or replace, with
  the specific dependency cost that justifies replacing. This is not a plan to
  replace Nextcloud wholesale; the default for a capability is to keep it
  unless the record shows a concrete cost to the community (an upgrade cycle we
  cannot follow, a licence boundary, data we cannot export).
- A first bespoke provider for whichever capability the records rank highest,
  most likely projects, behind a conformance suite, with an importer.
- Talk patches: the patches that are not specific to this network are proposed
  upstream, starting with the smaller ones, and the patch series is rebased
  onto the current stable Talk. The count that merged, or was declined with
  reasons, is published.
- At least three organisations other than the source network (union locals,
  co-ops, research networks) running Plinth in production.

**Verification.**

- Decision records exist for each named capability and are reviewed under the
  [`GOVERNANCE.md`](GOVERNANCE.md) substantive-decision process.
- The projects provider passes its conformance suite, and an import from a
  Nextcloud-backed deployment preserves content (documented diff report).
- Upstream pull requests are linked in the repository, with status.
- Each outside deployment has a public entry (with its consent) listing its
  providers, its ledger summary and one thing that did not work. We count a
  deployment only if it ran for at least 30 days with real members.

## Always-on work

- Keep the scrub-gate and `scrub:history` green. Every release is scanned.
- Keep honest health: no probe silently reports ok ([ADR-002](docs/ADR-002-honest-health-and-drift.md)).
- Documentation, runbooks and upgrade notes for each shipped change.
- Security review and dependency/licence audit before each tagged release;
  the first stable release (1.0) is a goal for after this plan, not inside it.

## Risks we know about

- **Member hardware is unreliable.** The compute pool assumes nodes come and
  go; the owned-first policy needs a fallback, and the ledger will show how
  often the fallback was used.
- **A native tables provider is a long tail.** NocoDB has years of edge cases.
  The first provider targets what the source network uses, and the importer
  reports what it could not convert instead of dropping it.
- **Outside deployments depend on people, not code.** Three is a target, not a
  promise; the quarter's report will state the actual number.

## Non-goals

Plinth does not aim to replace Authelia or lldap as identity systems, fork the
upstream applications it integrates with, or require a proprietary hosted
service. It does not accept private deployment code, real member data, or
assets without public provenance.

## Updating this roadmap

Changes to scope or ordering follow the substantive-decision process in
[`GOVERNANCE.md`](GOVERNANCE.md). Pull requests may update status once the
deliverables and their verification are merged.

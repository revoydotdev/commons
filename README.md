# Commons

**Commons** is open-source infrastructure for a member network that wants to own
the services it runs on, including the AI. It is the platform behind a
transnational research network's day-to-day tools, extracted and scrubbed so
other organisations can run it ([`PROVENANCE.md`](PROVENANCE.md)).

- License: [AGPL-3.0-or-later](LICENSE) (`SL Revoy and Commons contributors`)
- Package scope: `@commons/*`; environment prefix: `COMMONS_*`
- Status: pre-1.0. Parts of this README describe shipped code and parts
  describe work in progress; each is labelled below.

## What is different here

Commons is not another bundle of self-hosted apps. YunoHost, Cloudron and
Nextcloud AIO install and update apps well, and Commons does not try to compete
at that. It adds four things they do not:

1. **Capabilities, each owned by the network.** Tables, files, projects,
   calendar, chat, mail, forum, learning and AI inference are *interfaces*. A deployment picks
   one *provider* per interface: an adapter over an upstream project (NocoDB,
   Nextcloud, Stalwart, Lemmy, Moodle), Commons's own native implementation, or a hosted
   third-party service that must be declared and is never the default. The
   first native provider replaces NocoDB (tables); pieces of Nextcloud follow,
   capability by capability, only where the dependency costs the community
   more than the replacement would.
2. **AI served from hardware the community owns.** Live captions and
   translation already run on hardware the network controls: in production,
   caption audio goes to one member's GPU workstation, with hosted APIs used
   only when it is offline. The work in progress turns that single machine
   into a pool of member-donated GPUs and a hub's own machines: nodes register
   outbound, the router schedules owned hardware first, and hosted fallbacks
   are declared and off by default.
3. **A sovereignty ledger that does not flatter you.** It records which
   hardware actually served each capability and reports the share that ran on
   hardware the network owns. If a provider cannot say where it runs, the
   answer is "unknown", and unknown is not counted as sovereign.
4. **AI governed by the groups it affects.** Each AI capability is an access
   grant. A group turns it on for its own space; the default is off, and the
   default hardware policy is owned-only.

## Status

| Piece | Status |
| --- | --- |
| Portal, modules (membership, directory, CMS, ops), durable jobs, command bus | shipped (extracted from production) |
| lldap + Authelia identity, SSO bridges | shipped (extracted from production) |
| NocoDB, Nextcloud, Stalwart, Lemmy integrations | shipped (extracted from production) |
| ProjectHub (Nextcloud app) | shipped (extracted from production) |
| Nextcloud Talk patch series (90 patches) | shipped (extracted from production) |
| Live-caption router: GPU node first, hosted API fallback | shipped (extracted from production) |
| NLLB translation sidecar | shipped (extracted from production) |
| Monitoring and 45 runbooks | shipped (extracted from production) |
| Honest health and drift reporting ([ADR-002](docs/ADR-002-honest-health-and-drift.md)) | shipped (extracted from production) |
| Plugin contract v2 (provider declarations, capability registry) | built and wired into the API, not yet in production |
| Compute pool (member nodes register outbound, owned-first scheduling) | built and wired into the API, not yet in production |
| Sovereignty ledger and `/api/sovereignty` report | built and wired into the API, not yet in production |
| Bespoke tables provider and NocoDB importer | built, not yet in production (provider wired into the API) |
| Group-governed AI grants | built and wired (admin routes, audit log); grants are held in memory, not yet in production |
| Unified GraphQL gateway (`POST /graphql`, [`docs/GATEWAY.md`](docs/GATEWAY.md)) | built and wired into the API, not yet in production |
| Portal sign-in composed into the API (`apps/api/src/sessions.mjs`) | built and wired into the API, not yet in production |
| Installer: `commons-setup`, `commons-install`, ISO profile | built and tested in pieces; no real install was run and no ISO was built (see below) |
| Learning (Moodle) and forum (Lemmy) providers | built against fakes only (see the interface table) |
| Files, projects, calendar, chat (Nextcloud) and mail (Stalwart/Mailgun) adapters | built against fakes only (see the interface table) |
| Public sovereignty dashboard | planned |
| Bespoke projects/files/learning/forum providers | planned (design notes: [`docs/BESPOKE-NEXTCLOUD.md`](docs/BESPOKE-NEXTCLOUD.md), [`docs/BESPOKE-LEARNING.md`](docs/BESPOKE-LEARNING.md), [`docs/BESPOKE-FORUM.md`](docs/BESPOKE-FORUM.md)) |
| Live translated captions | planned |

### Interfaces and providers

One row per interface a deployment can enable. "Tested against the real
upstream" is **no** for every adapter that wraps an upstream: each was written
against the upstream's documented API and is tested only against a fake server
in this repository (`fake-nextcloud.mjs`, `fake-moodle.mjs`, `fake-lemmy.mjs`,
`fake-mail.mjs`, `fake-nocodb.mjs`). Each plugin README lists the specific
behaviours that are still unverified.

| Interface | Provider (plugin) | Kind | Tested against the real upstream |
| --- | --- | --- | --- |
| `tables/v1` | `tables-native` (`plugins/tables`) | bespoke | not applicable (runs on the deployment's Postgres) |
| `tables/v1` | NocoDB (`plugins/nocodb`) | upstream-adapter | no, fake only; the NocoDB SSO bridge and plugin ran in production before extraction, the `tables/v1` adapter is new |
| `files/v1` | Nextcloud (`plugins/nextcloud/adapters`) | upstream-adapter | no, fake only |
| `projects/v1` | Nextcloud (`plugins/nextcloud/adapters`) | upstream-adapter | no, fake only |
| `calendar/v1` | Nextcloud (`plugins/nextcloud/adapters`) | upstream-adapter | no, fake only |
| `chat/v1` | Nextcloud (`plugins/nextcloud/adapters`) | upstream-adapter | no, fake only |
| `mail/v1` | Stalwart (JMAP) and Mailgun (`plugins/mail`) | upstream-adapter | no, fake only |
| `forum/v1` | Lemmy (`plugins/forum`) | upstream-adapter | no, fake only |
| `learning/v1` | Moodle (`plugins/learning`) | upstream-adapter | no, fake only |
| `ai-inference/v1` | compute pool (`plugins/compute`) | bespoke | no; tested with in-process nodes, not on member hardware |

No hosted provider is enabled by default. Hosted services (for example
Mailgun, or a hosted caption API) appear in a plugin's `sovereignty` block as
declared external services. The interface contracts are in
`plugins/<name>/interface.mjs`, with the conformance suite beside them. A
native `learning/v1` or `forum/v1` provider does not exist; the design notes
above say what writing one would take.

The Nextcloud `chat/v1` post and `files/v1` write operations are refused by the
adapter for now: it talks to Nextcloud as one service account, and a write
would be attributed to that account, not to the member. See the
[roadmap](ROADMAP.md).

### Pick and choose

An organisation enables only the capabilities it wants. A deployment that runs
no forum has no `forum/v1` provider, and then no forum fields exist in the
GraphQL schema, no forum row appears in the capability list, and the installer
does not ask for Lemmy. The catalog the installer shows is generated from the
plugin manifests (`installer/build-catalog.mjs`), and the GraphQL schema is
composed at API startup from the interfaces that resolved, so neither can
advertise something the deployment does not run. A field that links two
capabilities would appear only when both are enabled (the mechanism exists; no
plugin ships one yet). Where an interface has more than one provider (tables:
`tables-native` or NocoDB), you choose one; two for one interface is refused.

"Shipped" means the code ran in production before extraction and its tests pass
here, except for the test files listed in `tools/test-quarantine.txt`, whose
inputs did not survive the extraction and are being restored. It does not mean the packaging is polished: Docker/Compose packaging is
a local demo stack, and a documented upgrade path is on the [roadmap](ROADMAP.md).
Dated plans and how each is verified are in [`ROADMAP.md`](ROADMAP.md).

## Architecture

The core owns identity, membership, contracts and registration. Everything
that touches an upstream or a model lives in a plugin or bridge, so a provider
can be replaced without rewriting the portal. Full detail, including the
capability/provider model, compute pool and ledger data flow, is in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```text
Member browser or script
      |  POST /graphql, /api/*
      v
+--------------------+        +------------------------------+
| Portal + modules   |  --->  | Authelia (SSO / sessions)   |
| core contracts     |        |            |                 |
+---------+----------+        |            v                 |
          |                   |      lldap (directory,       |
          | capability ->     |      users and groups)       |
          | provider registry +------------------------------+
          v
+---------------------------------------------+
| Providers: tables | files | mail | forum    |
| AI inference (compute pool -> hosted fallback)|
+---------------------------------------------+
          |  usage events (no content, no member ids)
          v
   Sovereignty ledger
```

### Components

- **Core (`packages/`)**: identity, membership, plugin manifests, health
  aggregation, durable jobs. Integration-agnostic.
- **Gateway (`packages/gateway`)**: builds one GraphQL schema at startup from
  the interfaces the registry resolved and enforces per-field access
  ([`docs/GATEWAY.md`](docs/GATEWAY.md),
  [`ADR-004`](docs/ADR-004-unified-gateway.md)).
- **Modules**: membership, directory, CMS, ops, auth and webmail use cases that
  run in the portal.
- **Portal**: signs members in against lldap (or accepts Authelia forward-auth
  from a trusted proxy, or a bearer token), resolves roles and groups from
  lldap, and stores no member passwords. The API composes this in
  `apps/api/src/sessions.mjs`.
- **Plugins and SSO bridges**: provider implementations and thin adapters that
  map a Commons identity onto each upstream's auth model. Upstream permissions
  remain authoritative.
- **ProjectHub (`nextcloud/projecthub/`)**: a Nextcloud app for project work,
  built from this repository, independent of the portal runtime.
- **Talk patches (`nextcloud/talk-patches/`)**: a series of patches on
  Nextcloud Talk (for example screening rooms, adaptive receive quality, a waiting room, project event rooms). Patches
  that are not specific to one network are offered upstream as ongoing work.
- **Scrub-gate (`tools/scrub-gate/`)**: scans the tree, and with
  `scrub:history` every commit, for private identifiers, member data,
  credentials, internal hosts and unprovenanced assets.

### Identity and trust model

1. **lldap** is the source of truth for accounts and groups.
2. **Authelia** provides authentication and session policy.
3. The portal and modules consume normalised identity and group claims and
   never receive upstream passwords.
4. Bridges translate claims for each upstream with scoped configuration, and
   upstreams keep final authorisation.

### Repository layout

```text
packages/                    @commons/* core and contracts
modules/                     membership, directory, cms, ops, auth, webmail
plugins/                     providers and interfaces: tables, nocodb, nextcloud
                             (adapters/), files, projects, calendar, chat, mail,
                             forum, learning, compute, live-whisper, nllb
plugins/*/sso-bridge/        per-integration SSO bridges and tests
packages/gateway/            GraphQL gateway (composed from enabled interfaces)
apps/                        API, worker, web portal
installer/                   commons-setup, commons-install, ISO profile, catalog
nextcloud/projecthub/        ProjectHub Nextcloud app
nextcloud/talk-patches/      90 patches on Nextcloud Talk
deploy/, docs/runbooks/      Compose, bare-metal units, monitoring, 45 runbooks
tools/scrub-gate/            repository leak scanner and tests
```

See [`ASSETS.md`](ASSETS.md) for font, SVG, and binary provenance, and
[`ROADMAP.md`](ROADMAP.md) for what lands in each quarter.

## Install

Details, flags and what is untested are in
[`installer/README.md`](installer/README.md). Three ways in, one engine
(`commons-setup`, `installer/commons_setup/`):

| Situation | Command |
| --- | --- |
| Blank machine | Boot the Commons ISO and run `commons-install` |
| Existing Arch host, shell | `commons-setup` (checklist) or `commons-setup --select a,b,c --yes` |
| Existing Arch host, browser | `commons-setup --gui` (127.0.0.1 only, one-time token on the console; use an SSH tunnel) |

Honest state: the engine's resolver and apply steps have unit tests with a
fake executor, and the GUI server and the `commons-install` config generator
have tests. **No real install has been run, no ISO has been built, and no VM
has booted.** Treat the installer as a reviewed draft until the roadmap item
for a first real install is closed. The installer targets Arch Linux only.

## Quickstart

### Prerequisites

- A current Node.js LTS release with npm (the repository uses npm workspaces).
- For a deployed stack: TLS reverse proxy, Authelia, lldap, and any upstream
  apps whose plugins you enable. `deploy/compose` builds a `commons-api` image
  and refuses to start without `COMMONS_SESSION_SECRET` (32+ characters);
  deployments can also run the services directly (`deploy/bare-metal`).

### Local development

From a clean checkout:

```bash
npm install
npm test            # Node test suites
npm run test:py     # Python sidecar tests (stdlib unittest)
npm run scrub:check # leak scan of the working tree
npm run scrub:history # leak scan of every commit
```

`npm run scrub:check` is mandatory before every commit and pull request; see
[`CONTRIBUTING.md`](CONTRIBUTING.md). `scrub:history` scans git history as well
as the tree; it is how we check that the extraction never carried private
identifiers into any commit (see [`PROVENANCE.md`](PROVENANCE.md)).

### Deployment outline

1. Copy `.env.example` to `.env` and set the `COMMONS_*` variables required by
   the modules and plugins you enable. Generate fresh secrets for your
   deployment and never commit `.env`.
2. Provide lldap and Authelia on your private network, register the portal as
   an Authelia client, and map lldap groups to the roles/modules your
   community needs. Use public HTTPS URLs and exact redirect URIs.
3. Enable only the plugins you run. Deploy the matching `sso-bridge` service
   for each integration and configure its scoped credentials through your
   secret manager or environment.
4. Package or install ProjectHub into Nextcloud's apps directory and enable it
   there. Build assets from source rather than copying generated chunks from
   another checkout.
5. Sign in with separate test member and administrator accounts to verify
   group mapping, module visibility, and plugin access before inviting members.

For production hardening, follow [`SECURITY.md`](SECURITY.md) and put every
service behind TLS.

## Project policies

| Document | Purpose |
| --- | --- |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Development workflow, DCO sign-off, AGPL headers, scrub-gate rules |
| [`SECURITY.md`](SECURITY.md) | Private vulnerability reporting and coordinated disclosure |
| [`GOVERNANCE.md`](GOVERNANCE.md) | Maintainer roles and decision-making |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | Community standards and enforcement |
| [`TRADEMARKS.md`](TRADEMARKS.md) | Commons name and mark usage policy |
| [`ASSETS.md`](ASSETS.md) | Font, SVG, and binary provenance ledger |
| [`ROADMAP.md`](ROADMAP.md) | Twelve-month plan, Q1-Q4 from June 2027 |
| [`PROVENANCE.md`](PROVENANCE.md) | Where this code came from and how it was scrubbed |
| [`docs/SOVEREIGNTY.md`](docs/SOVEREIGNTY.md) | What the sovereignty ledger measures, and what it does not |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Layers, capability/provider model, gateway, installer flow, compute pool, ledger |
| [`docs/GATEWAY.md`](docs/GATEWAY.md), [`docs/ADR-004-unified-gateway.md`](docs/ADR-004-unified-gateway.md) | The GraphQL gateway: use, configuration, how to add a schema or link module |
| [`installer/README.md`](installer/README.md) | The three install paths, ISO profile, what is untested |
| [`docs/BESPOKE-NEXTCLOUD.md`](docs/BESPOKE-NEXTCLOUD.md), [`docs/BESPOKE-LEARNING.md`](docs/BESPOKE-LEARNING.md), [`docs/BESPOKE-FORUM.md`](docs/BESPOKE-FORUM.md) | Design notes: what replacing each upstream would take |
| [`NOTICE`](NOTICE) | Copyright, licensing, and third-party notices |

## License

Commons is free software licensed under the **GNU Affero General Public License,
version 3 or later** (`AGPL-3.0-or-later`). Copyright (C) 2026 SL Revoy and
Commons contributors. See [`LICENSE`](LICENSE) for the complete license text and
[`NOTICE`](NOTICE) for notices.

The AGPL is a network copyleft license: if you modify Commons and let members
interact with it over a network, section 13 requires you to offer those users
the Corresponding Source of the version you are running. The AGPL does not
grant rights to the Commons name or marks; see [`TRADEMARKS.md`](TRADEMARKS.md).

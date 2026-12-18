# Commons Roadmap

Commons is pre-1.0. This is a twelve-month plan, four quarters starting June
2027. The goal for the year: a volunteer-run organisation can install one
integrated, self-hosted platform, run it without a sysadmin's full-time
attention, shape its interface without code, and run AI on hardware it and
its peers own, including a local model that helps maintain the platform
itself.

The plan is sized for how this project is built: one maintainer directing
coding agents, with conformance suites, review, the scrub gate and runbooks
as the checks. Each quarter lists a concrete deliverable and how we would
verify it. Anything not met is reported as not met. Status of what exists
today is in the [README](README.md#status); what is already built and what is
known to be open are in the two sections after the table.

| Quarter | Months | Deliverable |
| --- | --- | --- |
| Q1 | Jun-Aug 2027 | Commons 1.0: one containerised install of the integrated platform; the source network moves onto it |
| Q2 | Sep-Nov 2027 | Native tables replace NocoDB; every other non-free dependency replaced or given a documented exit (Nextcloud stays) |
| Q3 | Dec 2027-Feb 2028 | ProjectHub becomes Projector: the single, modular, no-code interface for the whole platform, with a visual builder sidecar |
| Q4 | Mar-May 2028 | Compute pooled across organisations for local inference; a small local model trained on Commons as a self-hosted concierge |

Work overlaps across quarters; the quarter is when the deliverable is due.

## Done so far

Built and tested in this repository (against fakes or in-process fixtures where
an upstream is involved); none of it has run in production. Status per piece is
in the [README](README.md#status).

- Plugin contract v2, capability registry, `tables-native` and the NocoDB importer (code for the Q2 replacement; the realistic-size import check is still open).
- Compute pool (code for Q4), sovereignty ledger and group-governed AI grants (shipped in 1.0); see open items below.
- Interfaces `files/v1`, `projects/v1`, `calendar/v1`, `chat/v1` with Nextcloud adapters (`plugins/nextcloud/adapters`), `mail/v1` with a Stalwart/Mailgun adapter, `forum/v1` with a Lemmy adapter (`plugins/forum`, design note `docs/BESPOKE-FORUM.md`), `learning/v1` with a Moodle adapter (`plugins/learning`, design note `docs/BESPOKE-LEARNING.md`). Each has a conformance suite and a gateway schema module. All adapters are tested against fakes only.
- Unified GraphQL gateway (`packages/gateway`, `apps/api/src/routes-graphql.mjs`, [`docs/GATEWAY.md`](docs/GATEWAY.md), [ADR-004](docs/ADR-004-unified-gateway.md)).
- Portal sign-in composed into the API: cookie session, trusted-proxy forward-auth, bearer tokens (`apps/api/src/sessions.mjs`).
- Installer: `commons-setup` (shell and `--gui`), `commons-install` (archinstall 4.5), minimal ISO profile, catalog generated from plugin manifests ([`installer/README.md`](installer/README.md)).
- `deploy/compose` builds a `commons-api` image and requires `COMMONS_SESSION_SECRET`.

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

## Q1 (Jun-Aug 2027): Commons 1.0, one integrated install

**Deliverable.**

- A containerised install (Compose first; the archinstall ISO stays as the
  bare-metal path) that brings up, wired together:
  - the GraphQL gateway over every enabled interface;
  - lldap and Authelia sign-on, with group-driven provisioning into each app;
  - the admin console (operations, permissions, CMS, email, listserv, status);
  - Nextcloud with ProjectHub and the Talk patch series;
  - Stalwart mail, the listserv and mail operations (relay, queue health);
  - NocoDB through `tables/v1` (replaced in Q2);
  - the member-card profile directory;
  - forum (Lemmy) and learning (Moodle) through their interfaces;
  - GPU inference exposed to the platform: CUDA for the speech-recognition
    and translation sidecars, registered as `ai-inference/v1` providers;
  - monitoring, alerting, append-only offsite backups and the sovereignty
    ledger, on from the first boot.
- Install, upgrade and migration guides (from Google Workspace, Slack and
  Basecamp), and the runbooks for every shipped service.
- The open items listed above are closed or explicitly deferred with a reason.
- A security review and dependency/licence audit before the 1.0 tag.

**Verification.**

- A clean install on a fresh machine, from the published artefacts only,
  reaches green health on every service, and the run is recorded.
- The source network runs on the 1.0 release, not on its private
  deployment, for at least 30 days with real members.
- Every adapter that was only tested against fakes has passed against a live
  upstream, and each plugin README says which behaviours were verified.
- An upgrade from a 1.0 release candidate to 1.0 keeps data and sign-ins.

## Q2 (Sep-Nov 2027): replace what is not free software

**Deliverable.**

- `tables-native` replaces NocoDB as the default `tables/v1` provider, with
  the importer moving a live NocoDB base (schema, rows, relations, attachment
  metadata) and a UI for the views the source network actually uses.
- An inventory of every non-free or hosted dependency, in the ledger's terms,
  and for each one a free replacement or a documented exit. Known today:
  Mailgun (inbound routing and outbound relay), hosted speech-recognition
  fallback, and hosted TURN/signalling for calls. Nextcloud is out of scope:
  it is free software and stays.
- Each replacement ships as a provider behind its existing interface, so a
  deployment can switch without code changes.

**Verification.**

- The NocoDB adapter and `tables-native` pass the same conformance suite; a
  realistic-size import reports every row it could not convert.
- The source network runs with NocoDB switched off for 30 days.
- The ledger shows the share of capability time served by free, self-hosted
  providers before and after, computed by the public script.

## Q3 (Dec 2027-Feb 2028): ProjectHub becomes Projector

**Deliverable.**

- Projector: ProjectHub grows from a Vue layer over Nextcloud into the single
  interface for the whole platform (projects, files, calls, tables, mail,
  forum, learning, directory, administration), built on the GraphQL gateway
  rather than on any one upstream's UI.
- A component library and layout schema: every screen is composed from
  declared components bound to gateway queries, so a deployment's interface
  is data, not a fork.
- A visual builder sidecar: organisers rearrange, restyle and relabel
  screens, save them as a versioned layout per deployment, and roll back.
- The design tokens, the dark mode and the accessibility rules carry across.

**Verification.**

- Every Projector screen renders from a layout file; a test fails if a
  screen hard-codes its structure.
- Two deployments with different layouts run the same release.
- A non-developer changes a screen with the builder, unassisted, in a
  recorded session, and the change survives an upgrade.
- An accessibility audit of the default layouts is published.

## Q4 (Mar-May 2028): pooled compute and a local concierge model

**Deliverable.**

- A compute pool across organisations, in the spirit of SETI@home: member and
  hub machines register over an outbound connection (no inbound ports on a
  home network), advertise models and capacity, and owners can pause their
  node or set its hours. Owned nodes are scheduled first; hosted fallback is
  used only where a group's policy allows it.
- A pilot with at least three organisations pooling GPUs for local inference
  (captions, translation, transcription).
- Training data built from the Commons codebase, Projector's component and
  style vocabulary (its Vue and CSS superset), the runbooks and every bundled
  component's code, published under the same licences.
- A small open-weight model, fine-tuned on that data, shipped as a
  first-class local component: a self-hosted concierge that answers
  maintenance questions from the runbooks, proposes fixes for an operator to
  approve, and helps organisers customise Projector screens.

**Verification.**

- Scheduler tests: owned node preferred; a node dropping mid-call does not end
  the stream; owner pause is honoured within a minute.
- A staged pilot with nodes on different home connections, one forced to
  fail, with measured latency published.
- An evaluation set of real maintenance and customisation tasks from the
  source network; the concierge's results are published against a baseline,
  including the tasks it got wrong.
- The concierge never changes a deployment on its own: every action it
  proposes needs an operator's approval, enforced and tested.

## Always-on work

- Keep the scrub-gate and `scrub:history` green. Every release is scanned.
- Keep honest health: no probe silently reports ok ([ADR-002](docs/ADR-002-honest-health-and-drift.md)).
- Documentation, runbooks and upgrade notes for each shipped change.
- Security review and dependency/licence audit before each tagged release.
- Keep the Talk patch series rebased on current stable Talk, and propose
  upstream the patches that are not specific to one network.

## Risks we know about

- **Member hardware is unreliable.** The compute pool assumes nodes come and
  go; the owned-first policy needs a fallback, and the ledger will show how
  often the fallback was used.
- **A native tables provider is a long tail.** NocoDB has years of edge cases.
  The first provider targets what the source network uses, and the importer
  reports what it could not convert instead of dropping it.
- **Outside deployments depend on people, not code.** Three pilot
  organisations is a target, not a promise; the quarter's report will state
  the actual number.
- **A no-code builder can become a second product.** Projector's builder is
  limited to the declared components; anything outside them is code, reviewed
  like any other change.
- **A small model trained on one codebase can be confidently wrong.** The
  concierge only proposes; operators approve, and its evaluation set includes
  the failures.
- **Agent-built code needs human-sized review.** Velocity comes from coding
  agents; every change still passes the conformance suites, the scrub gate and
  maintainer review before merge.

## Non-goals

Commons does not aim to replace Authelia or lldap as identity systems, fork the
upstream applications it integrates with, or require a proprietary hosted
service. It does not accept private deployment code, real member data, or
assets without public provenance.

## Updating this roadmap

Changes to scope or ordering follow the substantive-decision process in
[`GOVERNANCE.md`](GOVERNANCE.md). Pull requests may update status once the
deliverables and their verification are merged.

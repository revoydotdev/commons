# What Nextcloud is used for, and what to do about each part

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Status: design note, not an implementation. Nothing here changes code. It
exists so the question "can we stop depending on Nextcloud?" gets answered
per capability instead of as one yes or no.

Commons uses Nextcloud as seven different things at once. They are not equally
easy to replace, and a few are not worth replacing. The plan is the same
shape as `tables/v1`: define an interface for each capability a deployment
needs, let Nextcloud be one provider behind it, and write a bespoke provider
only where the cost of keeping Nextcloud is higher than the cost of owning
the code.

Sources read for this note: `plugins/nextcloud/**` (plugin, silo runner,
Collabora and notify_push units), `nextcloud/projecthub/**`,
`nextcloud/talk-patches/**`. Effort figures that depend on a real
deployment's history are left as `FILL` markers.

## What the platform asks Nextcloud for

A project ("silo") is provisioned in Nextcloud as one bundle: a group, a
Circle, a Collective (wiki), a Groupfolder (files), a Talk room, and optionally
a Deck board and a shared calendar. `plugins/nextcloud/silo-runner/` creates
and verifies that bundle; `plugins/nextcloud/plugin.mjs` reconciles
collective-to-group parity. ProjectHub (`nextcloud/projecthub/`) is a bespoke
Nextcloud app that sits on top and presents the bundle as one project home.

## Per-capability verdicts

| Capability | Nextcloud app | Verdict | Why |
|---|---|---|---|
| Files | Files, Groupfolders | Keep, put behind an interface | The product is the sync clients and WebDAV ecosystem, not the web UI |
| Projects and boards | Deck, Circles, plus ProjectHub | Replace, second after tables | ProjectHub is already our code; it is the part that breaks on every Nextcloud major |
| Wiki | Collectives | Defer | Replaceable (pages are Markdown), but ProjectHub keys project identity off it |
| Chat and calls | Talk (spreed) plus HPB, TURN, recording | Keep. Do not replace. Cut patch debt | Real-time media is a product, not a feature |
| Calendar | Calendar, CalDAV | Keep | Standard protocol; the cost is a handful of small hooks |
| Office documents | Nextcloud Office (richdocuments) + Collabora CODE | Keep as optional | Multi-year to replace; make it an add-on a deployment can omit |
| Contacts | Contacts, CardDAV | Replace, cheap, after tables | The platform only needs a member directory and vCard export |

"Keep" means a deployment still needs a running Nextcloud for that
capability. "Replace" means a bespoke provider, and Nextcloud can stay as an
upstream-adapter provider for communities that want it.

### Files

- What we use: Groupfolders mounted per project, ACLs by group, WebDAV sync
  from desktop and mobile clients, the web file browser, public share links.
- Cost of keeping: the version window. `plugins/nextcloud/plugin.mjs`
  enforces a supported Nextcloud 33-34 range for ProjectHub, so an upgrade
  past it is blocked until ProjectHub is reworked and tested. Groupfolders
  needs a compatible release for each Nextcloud major.
- Why not replace: a replacement has to speak WebDAV well enough for the
  existing sync clients, handle conflicts, and do server-side search and
  previews. That is a large, security-sensitive surface for little gain.
- Interface (`files/v1`, sketch): `listSpace(spaceId, path)`,
  `read(spaceId, path)`, `write(spaceId, path, stream, { actor })`,
  `createShareLink(spaceId, path, { expires })`, `quota(spaceId)`, plus
  `davUrl(spaceId)` so clients can mount it. Providers: `nextcloud`
  (upstream-adapter), later an S3 or plain-WebDAV adapter.

### Projects and boards

- What we use: Deck boards per project, Circles and groups for membership,
  and ProjectHub for the home page, categories, pinned and featured
  projects, participation tiers, notifications, email-reply-to-card and
  meeting reminders.
- Cost of keeping: ProjectHub is a Nextcloud app, so every Nextcloud major
  can break it. The header bar, unified search and CSS selectors it relies on
  have changed between majors; the repo has a selector smoke test because of
  this. Effort per upgrade: <!-- FILL: effort ProjectHub needed on the last
  Nextcloud major -->. It also needs LDAP group mirroring (cache flushes, group
  id collisions) to keep Nextcloud's idea of membership in step with the
  portal's.
- What replacing means: the portal already owns membership, groups and tiers.
  A bespoke project layer is the home page, a board, membership and
  notifications, built as portal pages over `tables/v1` (a board is a table
  with a status field) and the portal's own group model. That removes the
  mirroring and the version window for this capability.
- Interface (`projects/v1`, sketch): `listProjects(viewer)`,
  `getProject(id)`, `createProject({ name, groups })` returning the handles
  of the resources it made (files space, chat room, calendar), `members(id)`,
  `boards(id)`. The silo runner becomes one provider's `createProject`.
- Order: do this after `tables/v1` is in use, because boards and member
  rosters are tables.

### Wiki

- What we use: one Collective per project; ProjectHub builds every project
  card from the Collectives list, so the wiki is also the project registry.
- Cost of keeping: Collectives must have a release for each Nextcloud major;
  Circles sync is needed for a new group's members to appear.
- Why defer: replacement is straightforward (Markdown pages with revision
  history, which the portal CMS already has in some form), but it only pays
  off together with the projects change, because it removes the registry
  dependency at the same time. Do not do it first.
- Interface (`pages/v1`, sketch): `getPage(space, slug)`,
  `putPage(space, slug, markdown, { actor, expectedVersion })`,
  `history(space, slug)`, `tree(space)`. Same version and audit semantics as
  `tables/v1`.

### Chat and calls

- What we use: a Talk room per project, public guest rooms, scheduling from
  the calendar, in-call recording with consent and a central archive, live
  captions via an external speech service, tier-aware permissions.
- Cost of keeping: this is the most expensive part. The deployment runs a
  patched upstream `spreed` pinned to a single tag (`v24.0.3` in
  `nextcloud/talk-patches/README.md`) through a series of 89 patches plus
  overlay files. A Talk upgrade overwrites the bundles, so each Nextcloud major
  means rebasing the whole series onto the new tag. A trial rebase conflicts
  heavily in the same few files (`TopBar.vue`, `RightSidebar.vue`,
  `CallView.vue` among them): effort <!-- FILL: days for the last rebase -->.
  The patched bundles fail Nextcloud's code-integrity check by design. A
  signalling backend (HPB) and TURN server are separate services to run.
- Why not replace: chat alone is easy; calls are not. A replacement needs
  signalling, an SFU, TURN, recording, device handling across browsers, and
  years of bug fixes. We would be building a product we have no advantage in.
- What to do instead:
  1. Treat the patch series as debt. Sort the 89 patches into behaviour the
     platform needs (tier permissions, recording consent and archive, guest
     rules) and cosmetic layout changes. Propose the generic ones upstream
     and drop the cosmetic ones.
  2. Route platform code through a narrow interface so Talk internals stop
     leaking into ProjectHub.
  3. Keep the option of a different upstream (a self-hosted LiveKit or Jitsi
     deployment) as another upstream-adapter provider. That is a
     later experiment, not a plan.
- Interface (`rooms/v1`, sketch): `ensureRoom({ spaceId, kind })`,
  `joinUrl(roomId, viewer)`, `setPolicy(roomId, { lobby, guests, recording })`,
  `syncMembers(roomId, members)`, `onRecordingFinished(handler)`. Captions and
  AI features hang off this through the compute pool, not through Talk patches.

### Calendar

- What we use: a shared calendar per project, invitation email, meeting
  scheduling from Talk, group calendars shown on the ProjectHub home.
- Cost of keeping: modest. CalDAV is a stable standard that every client
  speaks. The deployment's local hooks are an invitation resend filter (so
  adding one guest does not re-mail everyone) and a mail template; both are
  small and have tests.
- Why keep: replacing it would mean owning CalDAV and iTIP scheduling for the
  sake of removing two small plugins.
- Interface (`calendar/v1`, sketch): `eventsFor(spaceId, range)`,
  `createEvent(spaceId, event, { actor })`, `subscribeUrl(spaceId)` (an
  iCalendar feed). Enough for the portal to show a schedule without
  Nextcloud-specific code.

### Office documents

- What we use: Nextcloud Office with a Collabora CODE container
  (`plugins/nextcloud/office/collabora.service`), so project files open in a
  browser editor.
- Cost of keeping: the `richdocuments` app version must match Nextcloud; the
  Collabora image tag must be pinned and re-tested; the service is
  memory-hungry; a reverse-proxy route and an allowed-origin setting must stay
  in step.
- Why not replace: a word processor and spreadsheet engine is the
  most expensive item on this list by a wide margin.
- What to do: declare it optional in the deployment config. A community
  without it still gets Markdown pages (wiki) and download/upload for files.
- Interface (`documents/v1`, sketch): `editorUrl(fileRef, viewer, { mode })`
  returning a URL or `null` when no editor is configured; callers must handle
  `null`.

### Contacts

- What we use: Contacts and CardDAV, plus a ProjectHub job that mirrors each
  project's active members into a read-only address book. The mirror exists
  because Nextcloud's system address book would otherwise show everyone to
  everyone and has to be blocked at the proxy.
- Cost of keeping: a background job, an nginx rule that must not be lost, and
  per-book sharing to keep consistent with group membership.
- What replacing means: the member directory is a table. Serve it in the
  portal (with the member's own visibility settings) and offer a vCard export
  per group. CardDAV device sync can stay a Nextcloud-only option for those
  who want it.
- Interface (`directory/v1`, sketch): `search(viewer, query)`,
  `group(groupId)`, `exportVCard(groupId)`. Backed by `tables/v1`.

### Cross-cutting: notify_push and identity

- `notify_push` is required for Files, Talk and Collectives. Without it every
  client polls PHP on a timer and a busy meeting exhausts the worker pool. It
  goes away only if the capabilities that need it do.
- Identity: Nextcloud mirrors the portal's LDAP groups. Group id collisions
  and cache flushes are operational cost that disappears for every capability
  that stops depending on Nextcloud groups.

## Order of work

1. `tables/v1` with native and NocoDB providers, and the importer. Done in
   `plugins/tables` and `plugins/nocodb/tables-adapter.mjs`.
2. `directory/v1` on tables. Small, removes a background job and a proxy rule.
3. `projects/v1` and the portal-side project home, with Nextcloud as one
   provider. Removes the ProjectHub version window for communities that move.
4. `pages/v1`, once projects no longer key off Collectives.
5. Talk: patch triage and a narrow `rooms/v1`. Keep Talk.
6. Files, calendar and office stay on Nextcloud behind interfaces.

A deployment that follows steps 1-4 still runs Nextcloud for files, calls,
calendar and optional office documents, but no longer depends on ProjectHub
surviving each Nextcloud upgrade for its project home, directory or boards.

## What this note does not claim

- No interface other than `tables/v1` exists in code. The sketches above are
  starting points, to be defined next to their first provider with a
  conformance suite, as `tables/v1` was.
- Effort numbers marked `FILL` need the deployment's own history.
- "Replace" is a recommendation about cost, not a promise that a bespoke
  provider will match Nextcloud's feature set. Each one should be adopted per
  community only after its conformance suite passes and an importer exists.

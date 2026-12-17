# Provenance

Plinth is a scrubbed extraction of a platform that has run the infrastructure
of a real transnational research network in production
(<!-- FILL: years in production -->). It was not written as a demo. The five
large commits at the start of this repository's history are the result of
that extraction, not a code dump written in a day.

What the production network looks like, for scale:
<!-- FILL: number of members, number of working groups, languages used in calls, number of live events or calls run, years in production -->.

## Why the history is fresh

The history was started over on purpose. The production repository contains
member data in old commits, organisation names, internal hostnames and
deployment-specific content, and rewriting such a history is error-prone: one
missed blob leaves a leak that is public forever. So nothing was carried over.
The files were copied in, scrubbed, and committed to a new repository whose
first commit is an empty skeleton.

The cost is that this repository cannot show the design history of the code.
That history exists in the private repository and is not published. Public
history starts at extraction and is real from there: the commits after the
five extraction commits are ordinary, small, reviewable changes.

## Extraction method

1. **Inventory.** Each production component was classified as generic
   (portal, identity, plugins, bridges, ProjectHub, Talk patches, sidecars,
   monitoring, runbooks), deployment-specific, or data.
2. **Copy and generalise.** Generic code was copied into the monorepo layout
   and its hard-coded hostnames, paths, group names and addresses replaced
   with `PLINTH_*` settings and `example.org` placeholders.
3. **Scrub-gate.** `tools/scrub-gate` scans file names and contents for
   private identifiers, member data, credentials, internal hosts and
   unprovenanced assets. The list of forbidden identifiers is kept outside
   the repository, so the public tool carries generic rules only.
4. **Tree and history.** `npm run scrub:check` scans the working tree;
   `npm run scrub:history` scans every commit, including messages. Both run
   in CI and are required before merge.
5. **Tests.** Production code that was extracted keeps the tests that came
   with it where those tests could be made independent of private data. The
   test suite (`npm test`, `npm run test:py`) runs on synthetic fixtures only.

## What was deliberately excluded

- **Member data**: rosters, profiles, applications, email, logs, backups.
- **Trademarks and branding**: the organisation's name, marks and logos.
  Plinth has its own name; see [`TRADEMARKS.md`](TRADEMARKS.md).
- **Site content**: the public website's copy, images and archives. The CMS
  module ships empty.
- **Production topology**: real hostnames, addresses, firewall rules,
  credentials, secret-store layout, and the specific service layout of the
  production host.
- **An enterprise-feature unlock script**: production carried a local script
  that enabled paid features of an upstream open-core application. It is not
  published and Plinth does not ship or endorse such tooling. Where an
  upstream has a paid tier, Plinth works with the free one.

## What this means for you

- Treat the code as running-in-production code that was generalised after the
  fact. Expect rough edges where generalisation was incomplete, and file
  them as issues.
- Nothing here can identify members of the source network. If you find
  something that does, report it under [`SECURITY.md`](SECURITY.md); it is
  treated as a defect in the scrub, and the report is handled privately.
- The source network does not own Plinth's code; its marks and data stay with
  it. <!-- FILL: confirm ownership/licensing statement with the source organisation before publishing -->

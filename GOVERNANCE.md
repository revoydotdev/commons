# Governance

Commons uses a lightweight **maintainer model**: contributors propose and build
changes in public, and a small group of maintainers stewards the codebase,
releases, security response, and project policies. Governance exists to keep
decisions predictable and reviewable, not to add bureaucracy.

## Principles

- **Open and self-hosted:** Commons runs on infrastructure its community
  controls. The project does not depend on a proprietary hosted service.
- **AGPL-3.0-or-later:** the license is a core commitment, not a temporary
  choice. Network users must be able to obtain Corresponding Source.
- **Privacy and provenance:** source, fixtures, docs, and assets are safe to
  publish. Private identifiers, credentials, personal data, and unprovenanced
  files never enter the repository.
- **Modular boundaries:** core stays integration-agnostic; plugin and
  deployment specifics stay in plugins, SSO bridges, or configuration.
- **Public reasoning:** substantive decisions are made in public issues or
  pull requests and recorded in the repository, except for security reports
  and conduct matters that require confidentiality.

## Roles

### Contributors

Anyone who follows [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) may contribute
issues, documentation, code, tests, reviews, or design feedback. Contributors
do not need commit access and retain copyright in their contributions under
the DCO.

### Maintainers

Maintainers are trusted contributors who collectively:

- review and merge pull requests, and enforce the contributing standards;
- cut releases and maintain release notes and source-availability information;
- respond to security reports under [`SECURITY.md`](SECURITY.md);
- steward [`GOVERNANCE.md`](GOVERNANCE.md), [`TRADEMARKS.md`](TRADEMARKS.md),
  [`ASSETS.md`](ASSETS.md), and the scrub-gate rules;
- manage repository permissions and CI configuration;
- resolve disputes and enforce the code of conduct.

Maintainers are listed through the canonical repository's maintainer/access
metadata and release notes. A maintainer who is a security responder may hold
access to embargoed reports and private security branches; those materials are
shared only on a need-to-know basis.

### Emeritus maintainers

A maintainer who steps away is recognized as an emeritus maintainer, with no
ongoing duties or elevated access. Emeritus maintainers may return to active
status after requesting it and receiving maintainer consensus.

## Decision-making

### Routine changes

Bug fixes, documentation updates, tests, and well-scoped changes that follow
existing contracts are accepted by normal pull-request review. One maintainer
approval is generally sufficient, and lazy consensus applies: if no maintainer
objects within a reasonable review window (normally five business days), the
change may be merged.

### Substantive decisions

Substantive changes include:

- architecture, public package contracts, plugin APIs, or data-model changes;
- changing a default that governs AI grants, hardware policy or hosted fallback;
- adding or removing a supported integration in a way that changes project
  scope;
- license, notice, trademark, governance, or security-policy changes;
- scrub-gate allowlists or changes that weaken repository checks;
- adding or removing maintainers;
- release, deprecation, or compatibility policy.

For these, open a public proposal (issue or draft pull request) describing the
problem, alternatives, and impact. Leave at least **five business days** for
comment. The normal outcome is rough consensus among maintainers, taking
contributor feedback into account. If objections remain unresolved after
good-faith discussion, the maintainers may call a vote:

- a quorum is a majority of active maintainers (at least two where the
  project has two or more maintainers);
- the proposal passes with a simple majority of votes cast, unless a higher
  threshold is specified here;
- a maintainer with a conflict of interest recuses from the decision;
- ties fail, and the proposal returns for revision;
- if there is only one active maintainer, that maintainer decides after the
  public comment period and explains the rationale.

Certain changes require a **two-thirds majority** of active maintainers:
changing the project's outbound license, and removing a maintainer for cause.
Any license change must also respect all copyright holders' rights and include
public legal review; AGPL-3.0-or-later is the project's default and expected
license.

### Urgent security work

Security responders may make or coordinate private fixes before public review
when disclosure would put users at risk. The process and timelines are in
[`SECURITY.md`](SECURITY.md). Fixes are merged publicly, and advisories include
credit and mitigation information once users can update.

## Governing AI capabilities

AI capabilities are access grants, like the other `cap-*` grants:
`ai-captions`, `ai-translation`, `ai-transcription` and
`ai-transcript-retention`.

- **Groups decide.** A group (a project, working group or hub) turns a
  capability on for its own space. Nobody else, including a Commons maintainer
  or a deployment administrator acting alone, turns it on for them. How a group
  records its decision is the group's own rule; Commons records the grant and
  who changed it in the audit trail.
- **Default off.** A capability is off for every group until that group enables
  it. New groups start with nothing enabled.
- **Owned-only by default.** A grant's `hardwarePolicy` defaults to
  `owned-only`: inference runs only on hardware owned by members or the
  organisation, and if none is available the capability is unavailable. A group
  may choose `allow-hosted-fallback`, and the sovereignty ledger then shows how
  often it was used. Providers must check the grant before running inference
  for a group's space.
- **Retention is separate.** Keeping transcripts is its own grant
  (`ai-transcript-retention`); enabling captions does not enable it.

## Who decides what for a deployment

Commons the project decides what the code can do. A deploying community decides
what its deployment does. The maintainers do not hold an operator key to any
deployment, do not receive its ledger or data, and cannot enable a capability,
a hosted fallback or telemetry there. Specifically, the deploying community
decides:

- which provider serves each capability, including whether any hosted
  provider is declared at all;
- which AI grants exist and which groups hold them;
- whether its sovereignty figures are published;
- whether and when to upgrade.

The project's defaults (off, owned-only, no hosted provider) are chosen so that
doing nothing is the conservative outcome. A change to those defaults is a
substantive decision under this document and is announced in release notes.

## Maintainer lifecycle

- **Nomination:** an active maintainer nominates a contributor with a sustained
  record of quality contributions, reviews, or community stewardship.
- **Appointment:** public notice for at least seven days and lazy consensus of
  active maintainers; an unresolved objection moves to the substantive
  decision vote.
- **Access hygiene:** maintainers enable multi-factor authentication on
  repository accounts and use least-privilege access.
- **Inactivity:** a maintainer inactive for nine months and unreachable after a
  good-faith check-in may be moved to emeritus status by a maintainer vote. The
  change is reversible on request.
- **Removal for cause:** serious breaches of the code of conduct, security
  policy, or contributor trust require a two-thirds vote of the remaining
  active maintainers after the affected maintainer has an opportunity to
  respond privately. Immediate access suspension is allowed when there is an
  active security risk.

## Releases and source availability

- Releases are cut from the default branch by maintainers, with tests and
  `npm run scrub:check` passing.
- Tags and release artifacts should be signed or accompanied by checksums
  where repository tooling allows.
- Each release publishes release notes and a source archive or repository link
  so operators and network users can obtain Corresponding Source. Modified
  deployments must offer their own Corresponding Source under AGPL section 13.
- Prebuilt binaries, fonts, and SVGs are released only if their provenance is
  recorded in [`ASSETS.md`](ASSETS.md) and their licenses permit redistribution.

## Amendments and appeals

Changes to this document follow the substantive-decision process: public
pull request, at least seven days for comment, and maintainer approval (or a
two-thirds vote if consensus fails). The rationale is recorded in the pull
request.

Anyone affected by a governance or enforcement decision may ask for a review by
uninvolved maintainers. Conduct appeals follow
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md); security disclosure disputes follow
[`SECURITY.md`](SECURITY.md). Decisions may be revisited when new evidence
appears.

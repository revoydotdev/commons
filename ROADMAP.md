# Plinth Roadmap

Plinth is pre-1.0. This roadmap describes seven outcomes, from the repository
scaffold and initial ProjectHub/SSO work through full extraction and a stable
release. Phases are ordered by dependency, but some work can proceed in
parallel across packages. Dates are intentionally omitted; status is updated
as phases land.

| Phase | Theme | Status |
| --- | --- | --- |
| 1 | Repository scaffold, legal/governance, and quality gates | In progress |
| 2 | ProjectHub for Nextcloud extraction | Planned |
| 3 | Federated identity contracts and SSO bridges | Planned |
| 4 | Plugin integration framework | Planned |
| 5 | Portal, modules, and administration | Planned |
| 6 | Full core and plugin extraction | Planned |
| 7 | Hardening, documentation, and stable release | Planned |

## Phase 1 — Repository scaffold and foundations

Establish the monorepo, project policies, and the guardrails every later phase
depends on.

- npm workspaces for `packages/*` and `plugins/*/sso-bridge` under the
  `@plinth/*` scope, with AGPL-3.0-or-later licensing and `NOTICE`;
- governance, contribution, security, conduct, trademark, asset, and roadmap
  documents;
- scrub-gate scanner and tests (`tools/scrub-gate`, `npm run scrub:check`,
  `npm run test:scrub`) with CI enforcement;
- baseline scripts, ignore rules, and test wiring for core and bridge
  packages;
- public-safe examples and `PLINTH_*` configuration conventions.

**Exit criteria:** a clean checkout installs, `npm run scrub:check` passes,
governance/license files are present, and no private identifiers or
unprovenanced assets exist in the tree.

## Phase 2 — ProjectHub for Nextcloud

Extract and package ProjectHub as a maintainable Nextcloud app under
`nextcloud/projecthub/`.

- move ProjectHub source, templates, styles, and localizations into the
  monorepo with a reproducible build;
- verify every SVG, icon, font, and binary and complete its row in
  [`ASSETS.md`](ASSETS.md), including first-party ProjectHub SVGs and,
  separately, Nunito under `OFL-1.1`;
- keep generated JS/CSS chunks out of version control and document the build
  and packaging flow;
- validate installation, enable/disable, upgrade, permissions, and
  accessibility in a supported Nextcloud environment;
- remove hard-coded deployment paths, hostnames, and private settings in favor
  of Nextcloud conventions and documented configuration.

**Exit criteria:** ProjectHub installs and runs from a built source archive,
its asset ledger is complete, and it contains no private deployment coupling.

## Phase 3 — Federated identity contracts and SSO bridges

Define the identity boundary between lldap, Authelia, Plinth, and upstream
apps, then implement the initial bridges.

- shared identity/membership contracts for users, groups, roles, and
  capabilities in core packages;
- Authelia session/SSO integration and lldap directory/group lookup contracts,
  with a test harness using synthetic accounts;
- SSO bridge implementations and documentation for **NocoDB**, **Nextcloud**,
  **Stalwart**, and **Lemmy** under `plugins/*/sso-bridge/`;
- group-to-role mapping, scoped claim release, secret handling via environment
  or secret stores, and least-privilege defaults;
- bridge tests covering login flows, group mapping, disabled accounts, and
  misconfiguration failures.

**Exit criteria:** each target bridge completes an end-to-end SSO login and
group-mapping path against test fixtures, and no bridge stores member
passwords.

## Phase 4 — Plugin integration framework

Turn integrations into a coherent, versioned plugin system rather than
one-off glue.

- plugin manifests, capability declarations, configuration schemas, and
  compatibility/version checks;
- enablement lifecycle, health checks, and operator diagnostics with
  redacted output;
- consistent naming, error handling, and documentation across plugins and
  bridges;
- safe defaults for optional plugins so a deployment only runs what it needs;
- integration tests covering enabled, disabled, and partially configured
  plugins.

**Exit criteria:** all four integrations install through a documented plugin
contract, a deployment can enable or omit any plugin, and configuration
errors are actionable without leaking secrets.

## Phase 5 — Portal, modules, and administration

Deliver the member-facing portal and the module runtime that sits on the core
contracts.

- authenticated portal shell with navigation for enabled modules and
  plugin launch surfaces;
- module contracts, registration, visibility rules, and group-based access;
- member profile/account views backed by lldap without duplicating directory
  storage;
- operator setup and administration views for module/plugin enablement and
  safe configuration status;
- portal design system and local Nunito font assets with provenance recorded
  in [`ASSETS.md`](ASSETS.md);
- end-to-end tests for sign-in, role/group visibility, and module routing.

**Exit criteria:** a member signs in through Authelia, sees only enabled
modules for their groups, and an administrator can configure the deployment
using documented `PLINTH_*` settings.

## Phase 6 — Full core and plugin extraction

Complete the extraction of all remaining capability and deployment-specific
logic into the public core/plugin structure.

- inventory remaining functionality still coupled to legacy deployment
  layouts, scripts, or hard-coded assumptions;
- move generic behavior into `@plinth/*` core packages and integration-specific
  behavior into plugins or SSO bridges;
- replace transitional shims, manual setup steps, and duplicated configuration
  with documented interfaces and migration paths;
- expand unit, integration, and security regression tests across core, portal,
  plugins, bridges, and ProjectHub;
- run scrub-gate and provenance audits across all historical and new files,
  including assets and docs.

**Exit criteria:** no deployment-specific code or data remains in the
repository, every integration is reachable through the plugin/bridge
contracts, and compatibility tests cover the documented upgrade path.

## Phase 7 — Hardening, documentation, and stable release

Prepare a dependable release that self-hosters can run and upgrade safely.

- threat model, security review, dependency/license audit, SBOM, and
  reproducible release artifacts;
- performance and reliability passes for the portal, bridges, and ProjectHub;
- accessibility review targeting WCAG 2.2 AA for member-facing interfaces;
- complete operator, upgrade, backup/restore, troubleshooting, and source-offer
  documentation for AGPL section 13 compliance;
- CI release pipeline with signed/checksummed artifacts, smoke tests, and
  published release notes;
- tag the first stable release and establish maintenance/security support
  windows.

**Exit criteria:** the release artifacts build reproducibly from public source,
the security and license reviews are closed or documented, upgrade tests pass,
and operators have an end-to-end deployment and maintenance guide.

## Non-goals

Plinth does not aim to replace Authelia or lldap as identity systems, fork the
upstream applications it integrates with, or require a proprietary hosted
service. The project also does not accept private deployment code, real member
data, or assets without public provenance.

## Updating this roadmap

Proposals that change phase scope or ordering follow the substantive-decision
process in [`GOVERNANCE.md`](GOVERNANCE.md). Pull requests may update status
and check off completed exit criteria once the corresponding deliverables and
tests are merged.

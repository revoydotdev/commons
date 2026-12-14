# Plinth

**Plinth** is a self-hosted, open-source member-network platform. It gives a
community one authenticated portal for its people and services, connecting a
federated **lldap + Authelia** identity layer to pluggable integrations for
**NocoDB**, **Nextcloud**, **Stalwart**, and **Lemmy**. **ProjectHub**, a
Nextcloud app for project work, is developed alongside Plinth.

- License: [AGPL-3.0-or-later](LICENSE) (`SL Revoy and Plinth contributors`)
- Package scope: `@plinth/*`
- Environment prefix: `PLINTH_*`
- Status: pre-1.0, under active development ([roadmap](ROADMAP.md))

## Architecture

Plinth is deliberately small at the core and explicit at the edges. The core
owns identity, membership, configuration contracts, and module/plugin
registration. Integrations live in plugins and SSO bridges so that upstream
applications can be replaced or omitted without rewriting the portal.

```text
Member browser
      |
      v
+--------------------+        +------------------------------+
| Portal + modules   |  --->  | Authelia (SSO / sessions)   |
| core contracts     |        |            |                 |
+---------+----------+        |            v                 |
          |                   |      lldap (directory,       |
          | plugin registry   |      users and groups)       |
          v                   +------------------------------+
+---------------------------------------------+
| Plugins + SSO bridges                       |
| NocoDB | Nextcloud | Stalwart | Lemmy       |
+---------------------------------------------+

Nextcloud  --->  ProjectHub (`nextcloud/projecthub/`)

Repository guard: scrub-gate (`tools/scrub-gate/`)
```

### Components

- **Core (`packages/`, `@plinth/*`)** — shared contracts and runtime for
  identity, membership, module/plugin manifests, settings validation, and
  capability registration. Core code stays integration-agnostic: vendor and
  deployment details belong at the edge.
- **Modules** — member-facing capabilities that run inside the portal, such as
  directory-backed views and plugin launch surfaces. Modules consume core
  contracts and can be enabled per deployment.
- **Portal** — the authenticated entry point for members. It presents enabled
  modules and integrations, delegates sign-in to Authelia, and resolves roles
  and group membership from lldap. Plinth does not store member passwords.
- **Plugins** — versioned integration descriptors and configuration for
  upstream services. A deployment enables only the plugins it needs.
- **SSO bridges (`plugins/*/sso-bridge/`)** — adapters that map an authenticated
  Plinth identity and group claims into each integration's authentication
  model (for example, OIDC, header-based SSO, or LDAP-backed lookup as
  required by that app). Bridges are intentionally thin: upstream permissions
  remain authoritative, secrets come from the environment or a secret store,
  and least privilege is the default.
- **Nextcloud / ProjectHub (`nextcloud/projecthub/`)** — ProjectHub is packaged
  as a Nextcloud app. It is built and released from this repository, uses
  Nextcloud's app conventions, and does not require the portal runtime to be
  installed. Generated JS/CSS chunks are build outputs and are not committed.
- **Scrub-gate (`tools/scrub-gate/`)** — a mandatory repository check that
  scans paths and file contents for private organisation identifiers, real
  member data, credentials, internal hostnames or IPs, and unprovenanced
  assets. It runs locally and in CI via `npm run scrub:check`.

### Identity and trust model

1. **lldap** is the source of truth for member accounts and groups.
2. **Authelia** provides authentication and session/SSO policy in front of the
   portal and connected services.
3. The **portal and modules** consume normalized identity and group claims from
   the core; they never receive upstream passwords.
4. **Plugins and SSO bridges** translate those claims for each upstream app
   with scoped configuration, and upstream apps retain final authorization
   decisions.
5. **Deployments** supply all environment-specific values through `PLINTH_*`
   variables and secret storage. No private hostnames, identifiers, or member
   data are committed to this repository.

### Repository layout

```text
packages/                    @plinth/* core, portal, and modules
plugins/*/sso-bridge/        per-integration SSO bridges and tests
nextcloud/projecthub/        ProjectHub Nextcloud app
tools/scrub-gate/            repository leak scanner and tests
```

See [`ASSETS.md`](ASSETS.md) for font, SVG, and binary provenance, and
[`ROADMAP.md`](ROADMAP.md) for what lands in each phase.

## Quickstart

### Prerequisites

- A current Node.js LTS release with npm (the repository uses npm workspaces).
- For a deployed stack: TLS reverse proxy, Authelia, lldap, and any upstream
  apps whose plugins you enable. Docker/Compose packaging is tracked in the
  roadmap; deployments can also run the services directly.

### Local development

From a clean checkout:

```bash
npm install
npm run scrub:check
npm run test:scrub
npm run test:core
npm run test:bridges
```

`npm run scrub:check` is mandatory before every commit and pull request; see
[`CONTRIBUTING.md`](CONTRIBUTING.md). As packages are extracted (see
[`ROADMAP.md`](ROADMAP.md)), the core and bridge test scripts exercise the
corresponding `node --test` suites.

### Deployment outline

1. Copy `.env.example` to `.env` and set the `PLINTH_*` variables required by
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
| [`TRADEMARKS.md`](TRADEMARKS.md) | Plinth name and mark usage policy |
| [`ASSETS.md`](ASSETS.md) | Font, SVG, and binary provenance ledger |
| [`ROADMAP.md`](ROADMAP.md) | Phases 1–7 from scaffold to full extraction and release |
| [`NOTICE`](NOTICE) | Copyright, licensing, and third-party notices |

## License

Plinth is free software licensed under the **GNU Affero General Public License,
version 3 or later** (`AGPL-3.0-or-later`). Copyright (C) 2026 SL Revoy and
Plinth contributors. See [`LICENSE`](LICENSE) for the complete license text and
[`NOTICE`](NOTICE) for notices.

The AGPL is a network copyleft license: if you modify Plinth and let members
interact with it over a network, section 13 requires you to offer those users
the Corresponding Source of the version you are running. The AGPL does not
grant rights to the Plinth name or marks; see [`TRADEMARKS.md`](TRADEMARKS.md).

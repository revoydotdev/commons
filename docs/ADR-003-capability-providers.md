# ADR-003: Capability providers and sovereignty declarations

- **Status:** Accepted
- **Scope:** `packages/core/src/manifest.mjs`, `packages/core/src/registry.mjs`, plugin manifests
- **License:** AGPL-3.0-or-later, copyright SL Revoy / Commons contributors

## Context

Commons started as a portal that connects to NocoDB, Nextcloud, a mail server
and a forum. The plugin contract (v1) says what a plugin can do but not what
backs a capability or what it depends on. Two needs followed:

1. A member network should be able to replace an implementation (for example
   NocoDB with a native tables provider) without changing the callers.
2. A network that claims to own its infrastructure should be able to show,
   per capability, what runs on hardware it controls and what calls out to a
   third party. ADR-002 already says unknown is not ok; the same applies to
   ownership claims.

## Decision

### Interfaces and providers

A capability is an *interface* with an id `<name>/v<major>`. A plugin
declares the interfaces it implements in `provides`, each with a `kind`:

- **bespoke**: Commons's own implementation, owned and changed by this project.
- **upstream-adapter**: Commons drives an open-source upstream (NocoDB,
  Nextcloud, Stalwart, Lemmy). The upstream's code and release schedule are
  not ours; the adapter pins versions (`versionPins`) and reconciles state.
- **hosted**: a service run by a third party. It is always declared and is
  never enabled by default.

A deployment chooses one provider per interface with
`capabilityProviders: { 'tables/v1': 'tables-native' }`. The core registry
resolves an interface to its provider, throws if two providers are configured
(or present without a choice) for one interface, and reports a required
interface with no provider as an `unknown` health probe.

### Interfaces live with their conformance suites

The interface definition is not in `@commons/core`. It lives next to its first
provider as `plugins/<x>/interface.mjs` plus a `conformance.mjs` suite that any
provider can run against itself. Reasons:

- The suite is the real definition. A type signature alone does not say what
  an implementation must do on edge cases; the tests do.
- A central interface list would need a core release for every new capability
  and would be written before any implementation proved it workable.
- A second provider (for example native tables next to the NocoDB adapter)
  proves the interface by passing the same suite. Core stays small: ids,
  resolution and conflict rules only.

### Sovereignty declarations

A v2 manifest must carry a `sovereignty` block: where the provider runs,
which upstream it wraps, where data lives, every external service it can
send data to (with `dataShared`, `optional`, `defaultEnabled` and an
`exitPath`), and an overall `exitPath`.

- The block is required so omission cannot read as "nothing to declare".
- External services are listed even when optional, because a configuration
  switch can turn them on.
- A `hosted` provider that enables an external service by default yields a
  validation warning, not an error: the manifest is well-formed, but the
  default conflicts with the opt-in rule.
- `registry.describe()` exposes these blocks as plain data so a status or
  ledger view can state what runs where without reading plugin code.

The declaration is a statement by the plugin author, checked for shape, not
for truth. Reviewers check it against the code, and tests pin the entries that
matter (for example that a hosted relay is off by default).

## Consequences

- v1 plugins keep loading and validating; they have no `provides`, so they are
  invisible to the registry until upgraded.
- Existing plugins gain manifests: NocoDB (`tables/v1`), Nextcloud (`files/v1`,
  `projects/v1`), mail (`mail/v1`, with the Mailgun relay declared) and forum
  (`forum/v1`). Interface ids for these are provisional until each gets a
  conformance suite.
- Declaring `externalServices` makes dependence on hosted services visible and
  therefore measurable; it does not by itself remove any of it.
- The registry rejects invalid manifests at construction, so a bad plugin
  fails at startup rather than appearing as a healthy but undeclared provider.

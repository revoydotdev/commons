# Contributing to Commons

Thank you for helping build Commons. This project is a self-hosted,
open-source member-network platform licensed **AGPL-3.0-or-later**. We welcome
code, tests, documentation, accessibility fixes, design feedback, and
well-scoped bug reports.

By participating, you agree to follow the
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Please do not report security
vulnerabilities in public issues; use [`SECURITY.md`](SECURITY.md).

## Licensing and copyright

All contributions are accepted under the **GNU Affero General Public License,
version 3 or later** (`AGPL-3.0-or-later`), matching the project's outgoing
license. There is no Contributor License Agreement (CLA) and no copyright
assignment: you keep copyright in your work, and the project distributes it
under AGPL-3.0-or-later.

New source files should carry an SPDX header and a project copyright line,
using the comment syntax of the file type:

```text
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 SL Revoy and Commons contributors
```

For scripts, styles, and markup, use `#`, `/* ... */`, or `<!-- ... -->` as
appropriate. Do not remove existing license notices or add terms that
conflict with AGPL-3.0-or-later.

## Developer Certificate of Origin (DCO)

Every commit must be signed off under the
[Developer Certificate of Origin, version 1.1](https://developercertificate.org/).
The sign-off is a legal statement that you wrote the change, or have the right
to submit it under the project license, and that you understand it may be
redistributed publicly.

Sign off each commit with:

```bash
git commit -s
```

This adds a trailer using your Git identity:

```text
Signed-off-by: Your Name <you@example.org>
```

Use an identity you are entitled to use and a reachable email address; commit
metadata is public. If you are contributing on behalf of an employer, make
sure you have permission and include the appropriate sign-off. Contributions
without a valid sign-off may be asked to amend before review.

## Scrub-gate requirements (mandatory)

Commons is developed in public, so repository contents must be safe to publish.
The scrub-gate (`npm run scrub:check`) scans file names and contents and fails
on private identifiers, secrets, personal data, internal infrastructure, and
unprovenanced assets. It is required locally and in CI.

Before opening a pull request:

```bash
npm run scrub:check     # working tree, public pattern set (private set too if configured)
npm run scrub:history   # commit messages, identities and file names on every ref
npm test                # discovers every *.test.mjs in the repo; no list to edit
npm run test:py         # python3 -m unittest in plugins/*/ that have test_*.py
```

`npm test` finds new `*.test.mjs` files by itself. A few files that fail
because of the repository extraction are listed with reasons in
`tools/test-quarantine.txt` and skipped visibly; do not add new failures there.
The ProjectHub component tests (`nextcloud/projecthub/src/**/*.test.js`) need
vitest and the Vue toolchain, so they run separately: `npm --prefix
nextcloud/projecthub ci && npm run test:projecthub`.

The scrub-gate always applies the public patterns in
`tools/scrub-gate/public-patterns.txt`. Maintainers additionally set
`SCRUB_FORBIDDEN_FILE` (or `SCRUB_FORBIDDEN_PATTERNS`) to a private list; you
do not need it. Intentional examples (such as `.env.example`) go in
`tools/scrub-gate/allowlist.txt` as `<path> | <reason>`.

Rules for every contribution:

- **No private organisations or deployments.** Do not include internal group
  names, project code names, private hostnames, ticket IDs, or customer names
  in code, comments, tests, fixtures, commit messages, or docs.
- **No real member or administrator data.** Use synthetic accounts, names,
  and fixtures. Use `@example.org` for email addresses and RFC 5737
  documentation ranges or `*.example.org` hostnames for examples.
- **No credentials or secrets.** Never commit passwords, API tokens, private
  keys, session cookies, `.env` files, backup dumps, or real logs. Use
  environment variables with the `COMMONS_*` prefix and document placeholder
  names instead.
- **No generated or staging output.** Do not commit `node_modules/`, build
  chunks (such as `nextcloud/projecthub/js/chunks/` or `css/chunks/`), local
  staging directories, or editor/OS files.
- **No unprovenanced assets.** Fonts, SVGs, images, and binary files need a
  row in [`ASSETS.md`](ASSETS.md) and the applicable license text. Keep SVG
  files free of scripts, remote trackers, and embedded private references.
- **Do not weaken the gate.** Removing rules, adding broad ignore patterns, or
  editing scanner allowlists requires maintainer review and a clear public
  justification. Add scanner tests with `tools/scrub-gate` changes.

If a check flags something that is genuinely public and safe, fix the example
to use a neutral placeholder rather than bypassing the check. If a real secret
was ever committed, treat it as compromised and report it under
[`SECURITY.md`](SECURITY.md); rewriting history alone does not revoke it.

## Development workflow

1. Open or find an issue describing the problem before large changes. For
   small fixes, a focused pull request is fine.
2. Keep changes aligned with the architecture: core stays integration-agnostic,
   plugin-specific behavior belongs in `plugins/<name>/sso-bridge/` or the
   plugin package, and ProjectHub changes stay inside `nextcloud/projecthub/`.
3. Add or update tests for behavior changes. Use Node's built-in test runner
   patterns used by the repository (`test:scrub`, `test:core`, `test:bridges`).
4. Write clear commit messages, preferably in Conventional Commits form
   (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`), and keep each
   commit focused. Include the DCO sign-off.
5. Update documentation when behavior, configuration, assets, or public
   contracts change: [`README.md`](README.md), [`ASSETS.md`](ASSETS.md),
   [`NOTICE`](NOTICE), or the relevant package README. Configuration examples
   use `COMMONS_*` placeholders and safe example domains.
6. Open a pull request with a short summary, test evidence, and any
   security/licensing considerations. Link the issue it resolves.

## Where help is most useful

The [roadmap](ROADMAP.md) lists the year's deliverables. Good places to start:

- **Providers.** Implementing or porting a provider for an interface (tables
  first) means passing that interface's conformance suite
  (`plugins/<x>/conformance.mjs`) and filling in the `sovereignty` block
  honestly: where it runs, what external services it calls, whether they are
  on by default, and how you leave. A provider that cannot answer those
  questions should declare `unknown`, not guess.
- **Compute-pool nodes and models.** Hardware and model reports from real
  setups, including failures, are worth more than benchmarks.
- **Languages.** Caption and translation quality reviews by native speakers.
- **Outside deployments.** If your organisation runs Commons, tell us what
  broke. Those reports shape the roadmap more than feature requests.

Two project rules affect design review. Hosted services are never a default,
and AI features are off until a group turns them on
([`GOVERNANCE.md`](GOVERNANCE.md)). Usage events and logs must never carry
member identifiers, audio or text.

## Review and acceptance

A maintainer reviews each pull request for correctness, tests, security,
licensing, scrub-gate compliance, and fit with the roadmap. At least one
maintainer approval is required before merge unless the change is a trivial
documentation fix handled by a maintainer. Reviewers may ask for changes or
decline work that conflicts with the project's scope or governance. Decisions
follow [`GOVERNANCE.md`](GOVERNANCE.md).

## Pull-request checklist

- [ ] The change is scoped and the linked issue is addressed.
- [ ] Tests pass locally for touched areas (`npm run test:core`,
      `npm run test:bridges`, or `npm run test:scrub` as applicable).
- [ ] `npm run scrub:check` passes.
- [ ] Every commit has a `Signed-off-by:` trailer under DCO 1.1.
- [ ] New files have the AGPL-3.0-or-later SPDX header.
- [ ] New assets are listed in [`ASSETS.md`](ASSETS.md) with license/origin.
- [ ] No private identifiers, secrets, real member data, or internal hosts are
      present.

## Reporting bugs and proposing features

Use the public issue tracker for bugs and feature proposals. Include steps to
reproduce, expected vs. actual behavior, affected component, and a sanitized
environment description (versions, not secrets or private hostnames).
Roadmap-scale ideas belong in a public discussion against
[`ROADMAP.md`](ROADMAP.md) before implementation.

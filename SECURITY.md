# Security Policy

Commons handles member identity, group membership, and SSO hand-offs for a
self-hosted community. We take vulnerability reports seriously and ask that
you report them privately so we can fix them before disclosure.

## Supported versions

Commons is pre-1.0 and under active development. Security fixes land on the
default branch and are included in the next tagged pre-release.

| Version | Supported |
| --- | --- |
| Default branch / latest pre-release | Yes, best effort |
| Older pre-releases and snapshots | No |

After 1.0, the latest stable minor release and the previous minor release will
receive security fixes for at least six months after the newer release. This
table will be updated when stable releases begin.

## Reporting a vulnerability

**Do not open a public issue, pull request, or discussion for a suspected
vulnerability.**

Preferred channel: submit a private **security advisory** through the
canonical repository host (for example, the repository's "Report a
vulnerability" form). If private advisories are unavailable, email
**security@example.org** with the subject `Commons security report`.

Please include:

- affected component(s) and paths (`packages/`, `plugins/*/sso-bridge/`,
  `nextcloud/projecthub/`, `tools/scrub-gate/`, or deployment docs);
- affected version, commit, or branch;
- a clear description of the issue and its security impact;
- reproduction steps or a minimal proof of concept, using test accounts and
  redacted data;
- any suggested fix or mitigation, if you have one;
- whether you plan to publish, and your preferred credit name.

Never send live credentials, session tokens, private keys, member data, or
unredacted production logs. Use `@example.org` addresses and documentation
ranges in examples.

## What to expect

| Stage | Target |
| --- | --- |
| Acknowledge receipt | Within 3 business days |
| Initial triage and severity assessment | Within 7 business days |
| Status updates | At least every 7 days while the report is active |
| Fix or documented mitigation | Usually within 90 days, sooner for high severity |

Timelines are goals, not guarantees. Complex issues or upstream dependencies
may require more time; we will explain delays and agree on a disclosure date
with you. We will coordinate a CVE or advisory where appropriate and credit
reporters in the advisory unless they ask to remain anonymous.

## Coordinated disclosure

We prefer coordinated disclosure. Please keep the report and details private
until a fix is available or an agreed embargo period has ended. If a report is
actively exploited, tell us immediately so we can prioritize mitigation and
coordinate earlier disclosure. We may publish an advisory with a fix, affected
versions, mitigations, and credit once users have a reasonable path to update.
We will not publish your personal contact details.

## Scope

In scope:

- source code and tests in `packages/`, `plugins/*/sso-bridge/`,
  `nextcloud/projecthub/`, and `tools/scrub-gate/`;
- authentication, session, group-mapping, and authorization logic in Commons
  components and SSO bridges;
- secret handling and configuration loading in project code;
- repository scripts, CI configuration, and documentation that could cause a
  deployment to become insecure;
- supply-chain issues in project-owned build or release tooling.

Out of scope, unless Commons's own bridge or configuration turns the issue into
a Commons vulnerability:

- vulnerabilities solely in upstream projects such as Authelia, lldap,
  NocoDB, Nextcloud, Stalwart, or Lemmy — report those to the upstream
  maintainers, and notify us only if the Commons integration is affected;
- misconfiguration of a particular deployment (exposed admin interfaces,
  missing TLS, weak operator secrets, unpatched upstream services);
- denial of service from unbounded resource use, missing security headers
  without demonstrable impact, and automated scanner output without a
  reproducible proof of concept;
- social engineering, physical access, and issues requiring access to a
  member's device or already-compromised credentials.

## Safe harbor

We welcome good-faith security research that follows this policy. We will not
pursue legal action against researchers who:

- test only systems and accounts they own or have explicit permission to test;
- avoid accessing, changing, or exfiltrating other members' data, and stop and
  report immediately if such data is encountered;
- avoid disrupting or degrading services, and do not run destructive tests,
  spam, or denial-of-service attacks;
- do not exploit a finding beyond the minimum needed to confirm it;
- report promptly and keep details private until coordinated disclosure.

Good-faith research conducted under this policy is considered authorized
activity for the project's purposes; this statement does not override
applicable law or bind third-party service providers.

## Operator hardening baseline

Self-hosters should use HTTPS everywhere, keep Authelia, lldap, Nextcloud, and
plugin apps patched, scope bridge credentials and `COMMONS_*` secrets to the
minimum required, keep `.env` and secret stores out of version control, and
run `npm run scrub:check` before publishing a fork or deployment artifact.
Rotate credentials immediately if a secret is ever committed.

## Out-of-band contact

For conduct concerns, use [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). For
trademark permissions, see [`TRADEMARKS.md`](TRADEMARKS.md). For ordinary bugs,
use the public issue tracker after confirming the report does not contain
sensitive information.

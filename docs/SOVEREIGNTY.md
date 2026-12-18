# Sovereignty: what Commons measures and what it does not

This page explains, for a member or an operator, what the sovereignty ledger
reports. The ledger code and its data model are described in
[`ARCHITECTURE.md`](ARCHITECTURE.md). Status: the ledger is in progress and
the public dashboard is planned; see [`ROADMAP.md`](ROADMAP.md).

## The question

"Does this network run on hardware it owns, or on someone else's?" The answer
is rarely all or nothing. A network may serve its files from a machine in a
member's office, send mail through a hosted relay, and run captions on a
member's GPU when it is switched on and a hosted API when it is not. The ledger
exists to say which, with numbers, and to keep saying it as things change.

## What is recorded

Two kinds of facts.

**Declared facts, per provider.** Each provider states in its manifest where it
runs (`self-hosted`, `member-hardware`, `third-party`, `mixed`), what upstream
project it wraps if any, where its data lives, every external service it
depends on and what data goes to it, and its exit path: how you leave. A
provider with an external service must say whether that service is optional
and whether it is on by default. Hosted services are never on by default.

**Observed facts, per use.** Each time a provider runs inference, it records a
usage event: which capability, which model, which node, who owns that node's
hardware (`member`, `organisation`, `third-party`, `unknown`), when, how long,
and whether it worked.

Events never contain member identifiers, audio or text. The ledger can tell you
that 40 minutes of captions ran on a member's GPU. It cannot tell you whose
call it was or what was said.

## How the number is computed

For a period, the sovereignty share of a capability is the time served on
hardware owned by a member or the organisation, divided by all time served.
Three rules keep it honest:

- **Unknown is not sovereign.** Hardware owner `unknown` counts in the
  denominator and not in the numerator. A provider that cannot say where it
  ran lowers the score.
- **No data is not good news.** A capability with no recorded events shows
  "no data", not 100 percent and not zero. A provider that is not installed
  shows as a missing provider, not as healthy.
- **Declared is not observed.** A provider that declares `self-hosted` but
  whose events say otherwise is reported as a mismatch.

This is the same principle as [ADR-002](ADR-002-honest-health-and-drift.md),
applied to ownership instead of uptime.

## What the number does not say

- It does not measure the network's whole dependency surface. Domain
  registration, TLS certificates, the electricity supply and the operating
  system are outside it. The declared external services list is the place
  to be thorough about the rest.
- Time on owned hardware is a proxy. A member's laptop that is owned but is
  frequently off is owned and unreliable; the ledger reports the share served
  and the fallback rate together.
- Ownership of hardware is not ownership of the model. Open-weights models run
  on community hardware are better than a hosted API for dependency, but their
  training data and licences are someone else's. The model name is recorded so
  that this can be judged.
- It records what Commons's providers do. Commons cannot see what an upstream
  application does on its own.

## Governing it

Turning an AI capability on for a group's space is a group decision, with a
default of off and a default hardware policy of owned-only. A group can allow
hosted fallback for its own space; the ledger then shows how often it was used.
See [`GOVERNANCE.md`](../GOVERNANCE.md).

## Reading the dashboard

The public dashboard (planned) shows, per capability and per month: share on
owned hardware, share on hosted services, share unknown, the fallback rate, the
number of registered nodes, and the declared external services. It publishes
the same figures the operators see.

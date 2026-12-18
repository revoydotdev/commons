# ADR-004: Unified GraphQL gateway

- **Status:** Accepted
- **Scope:** `packages/gateway`, `plugins/*/graphql.mjs`, `plugins/*/graphql-links.mjs`, `apps/api/src/routes-graphql.mjs`
- **License:** AGPL-3.0-or-later, copyright SL Revoy / Commons contributors

## Context

ADR-003 made each capability an interface with one provider per deployment. Clients of the
platform (the web app, member tools, scripts) still reach each capability through its own
REST routes with its own conventions. Two problems follow:

1. A client that wants a table row, a forum thread and a group's AI grants makes three kinds of
   call, and the access rules are enforced separately in each.
2. A deployment that did not pick a capability should not advertise it. A route that answers
   "not enabled" is still a surface; a type that does not exist is not.

## Decision

### One endpoint, composed at startup

`POST /graphql` serves one schema built when the API starts, from the interfaces the registry
resolved. An interface with no provider contributes no types and no fields, which tests prove by
introspection. Unprovided interfaces are listed under `skipped` in `gateway.describe()`.

### GraphQL, with exactly one dependency

The need is typed, self-describing reads across capabilities with per-field access control and
client-chosen shapes. GraphQL gives that and a schema that doubles as the catalogue of what a
deployment enables. The dependency is `graphql` (graphql-js), pinned to the 16 line: 17 requires
Node 22 and the repository supports Node 20. We do not take graphql-tools, Apollo, Yoga or
dataloader. What those would have supplied is small and is written in the package: SDL merging
(`parse` + `buildASTSchema`), resolver attachment by walking the type map, a 50-line per-request
batching loader, and depth/cost analysis. Keeping the dependency surface at one library matters
for an AGPL project whose operators audit what they run.

### Schema modules live with interfaces

`plugins/<x>/graphql.mjs` sits beside `interface.mjs` and `conformance.mjs`. The module that
defines what `tables/v1` means also defines how it appears in GraphQL, and it is written against
the interface, never a concrete provider: swapping NocoDB for the native provider changes
nothing in the schema. A new plugin joins the API by adding a file; the API route imports
`graphql.mjs` for each provider the registry resolved and names no plugin.

A module is SDL plus resolvers, an `access` map, and `nodes` for global ids. Type names are
prefixed by capability (`TablesRow`, `ComputeGrant`). A schema module may extend only `Query`
and `Mutation` and its own types.

### Link modules

Anything that spans two capabilities lives in `plugins/<x>/graphql-links.mjs` with a `requires`
list. The gateway loads a link module only when every required interface is enabled and has a
schema module. This keeps pick-and-choose clean: a forum-less deployment never sees
`ProjectsProject.forumCommunity`, and neither module has to know about the other. Link modules
may extend any enabled type and must protect the fields they add with their own `access` rule, so
holding a grant for one side does not unlock the other.

### Deny by default, enforced centrally

Resolvers do not check permissions. The gateway wraps every root field, and any other field with
an `access` entry:

- Startup fails if a module declares a root field with no `access` entry, an entry for a field
  it does not declare, a node type without a `Node.<Type>` entry, or a root field without a
  resolver. Two modules defining the same type or field also fail, naming both.
- A viewer is required unless the field is in the operator's `publicFields` list (default:
  `capabilities` and `sovereignty`, which are already public over REST).
- A rule is `'authenticated'`, a grant name, or a function of the arguments returning one.
  `cap-*` grants call `canAccessCapability` from core policy. `ai-*` grants are per group, so the
  gateway requires the viewer to belong to the group (`canAccessSilo`) and the group's grant to
  be enabled in AI governance (`getGrant`); without a `groupId` argument, any of the viewer's own
  groups with the grant on is enough. An unknown grant name, a throwing rule or a junk return
  denies.
- `node(id)` dispatches to the owning module by id prefix and applies that module's
  `Node.<Type>` rule. Ids are `base64url("<prefix>:<localId>")`, canonical only, and carry no
  authority.

### Limits and errors

A request is parsed, validated, then analysed before any resolver runs. Depth, cost (list fields
multiply by their `limit`/`first` argument or a default), query length and token count are
bounded; introspection can be disabled, which also strips "did you mean" hints from validation
errors. Errors thrown by resolvers become `Internal error (ref: <uuid>)`; the detail is logged
with the same uuid after scrubbing bearer tokens, JWTs, URL credentials and `token=`-style
pairs. A module that wants the caller to see a message throws `GatewayError`; the tables module
does this for validation, not-found and conflict errors that the caller caused.

### Viewer

The API resolves a viewer `{ id, displayName, groups }` per request and the gateway derives the
principal from the groups with the deployment's policy vocabulary. The shipped resolver maps a
bearer token to a username and reads that user's groups from the identity adapter; a deployment
with real sessions passes its own `resolveViewer`. A bearer token that matches nothing is a 401,
never an anonymous request.

## Out of scope, and how it would be added

- **Subscriptions.** Modules may not extend `Subscription`; startup fails if they try. Adding
  them means a transport (SSE or WebSocket) in the API layer, `Subscription` in the base schema,
  and the same `access` map applied at subscribe time. The enforcement wrapper already takes a
  label, rule and context, so it extends without a rewrite.
- **Federation across deployments.** One gateway describes one deployment. Two networks sharing
  data would add a signed, explicit link module per peer (its `requires` naming a peer
  interface), with the peer's grants mapped to local groups. Nothing in the id scheme or the
  module contract blocks this; it is a design of its own, not a flag.
- **Persisted queries, per-viewer rate limits and response caching.** The cost number is the
  hook for rate limiting; none of these exist yet.
- **File uploads.** `attachment-ref` fields carry references; upload stays on REST.

## Consequences

- Adding a capability costs one file and its access map; forgetting the map is a startup error,
  not a hole.
- The schema reveals what a deployment runs, to any viewer who may introspect. Production should
  set `gateway.introspection: false` unless it wants a public schema.
- Resolver authors write against one request context and never re-check grants; a resolver that
  needs finer checks (a row-level rule) does them itself and throws `GatewayError('FORBIDDEN')`.
- `graphql` 16 will need a major upgrade when Node 20 support is dropped; the package keeps
  graphql-js use to a small, listed set of calls.

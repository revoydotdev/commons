# GraphQL gateway

One endpoint, `POST /graphql`, built at startup from the capabilities your deployment enabled.
Design and reasoning: [ADR-004](ADR-004-unified-gateway.md). Code: `packages/gateway`.

## Using it

```bash
curl -s localhost:8080/graphql \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer <token>' \
  -d '{"query":"{ viewer { id role capabilities } }"}'
```

- The body must be `application/json` with `query`, and optionally `variables` and `operationName`.
- Requests without credentials run as anonymous. Only `capabilities` and `sovereignty` answer
  anonymously; everything else returns `UNAUTHENTICATED`. A credential that matches nothing is
  HTTP 401. See Authentication below.
- HTTP 400 means the request never executed (syntax, validation, depth or cost). Errors during
  execution come back with status 200 and an `errors` array, as GraphQL clients expect.
- Error codes you will see: `UNAUTHENTICATED`, `FORBIDDEN`, `BAD_USER_INPUT`, `NOT_FOUND`,
  `CONFLICT`, `QUERY_TOO_DEEP`, `QUERY_TOO_COSTLY`, `INTERNAL` (with a `correlationId` to quote
  to an operator).

### Authentication

The viewer (id, display name, groups) comes from the first valid credential, in this order:

1. **Session cookie.** `<slug>.sid`, the access JWT that `POST /api/auth/login` sets (HttpOnly,
   15 minutes; renew with `POST /api/auth/refresh`). The viewer is read from the token's claims,
   so group changes show up after the next refresh. A `mutation` sent this way must also carry
   `X-CSRF-Token` equal to the `<slug>.csrf` cookie (double submit), or the answer is 403 `CSRF`.
   Queries do not need it. Requests marked `Sec-Fetch-Site: cross-site` are refused.
2. **Forward-auth headers.** `Remote-User`, `Remote-Email`, `Remote-Groups` (and `Remote-Name`)
   as set by nginx after Authelia approves. Used only when `COMMONS_TRUST_FORWARD_AUTH=true` and
   the TCP peer is listed in `COMMONS_TRUSTED_PROXIES` (IPs or IPv4 CIDRs). Off by default. From
   any other peer the headers are plain client input and are ignored. Your nginx must overwrite
   them on every proxied request, as `deploy/bare-metal/nginx` does.
3. **`Authorization: Bearer <access JWT>`**, the same token the cookie holds, for scripts.
4. **`Authorization: Bearer <static token>`** from `COMMONS_VIEWER_TOKENS[_FILE]`, a JSON object
   `{ "<username>": "<token>" }` (16+ characters each). The username must exist in the identity
   adapter; its groups are used.

Sign-in needs `COMMONS_SESSION_SECRET[_FILE]` (32+ characters, signs the JWTs). Without it the
`/api/auth/*` routes answer 404 and only static bearer tokens work. Cookie settings:
`COMMONS_COOKIE_SLUG` (default the org slug), `COMMONS_COOKIE_DOMAIN` (default the org domain),
`COMMONS_COOKIE_SECURE=false` only for plain-http development.

The API sends no CORS headers, so a browser on another origin cannot make credentialed calls to
`/graphql`. Serve the web app from the same origin as the API.

`options.resolveViewer(req)` (passed to `createCommonsApp` as `gateway.resolveViewer`) replaces
all of the above for deployments that bring their own sessions.

### Configuration

Under `gateway` in the API config:

| key | default | meaning |
|---|---|---|
| `introspection` | on, except when `NODE_ENV=production` | allow `__schema` / `__type` |
| `playground` | `false` | serve a bare query page on `GET /graphql` |
| `limits.maxDepth` | 10 | deepest allowed selection |
| `limits.maxCost` | 1000 | field cost; a list multiplies its children by `limit`/`first`, default 10 |
| `limits.maxQueryLength` | 20000 | characters |
| `publicFields` | `Query.capabilities`, `Query.sovereignty` | root fields callable without a viewer |

Tokens: `secrets.viewerTokens` is `{ "<username>": "<token>" }`; the username is looked up in the
identity adapter for its groups. Pass `gateway.resolveViewer(req)` to `createCommonsApp` to use
real sessions instead; it returns `{ id, displayName, groups }`, `null` for anonymous, or
`undefined` for "credentials presented but invalid".

## Example queries

```graphql
# What this deployment runs, and on whose hardware. No sign-in needed.
{ capabilities { interface provider { id kind } status sovereignty } sovereignty }

# Tables (needs cap-tables-read)
{ tables { id name fields { name type } } }
query($t: ID!) {
  tablesRows(table: $t, filter: [{ field: "Name", op: contains, value: "a" }], limit: 20) {
    total
    rows { id version values }
  }
}

# Write (needs cap-tables-edit)
mutation($t: ID!) { tablesCreateRow(table: $t, values: { Name: "Ada" }) { id values } }
mutation($r: ID!) { tablesUpdateRow(id: $r, patch: { Name: null }, expectedVersion: 1) { version } }

# Any node by global id
query($id: ID!) { node(id: $id) { __typename id ... on TablesRow { values table { name } } } }

# AI inference (the group's grant must be on; group ids are silo slugs)
{ computeMyGrants { groupId capability enabled hardwarePolicy } computeCapacity { capability available } }
mutation {
  computeSubmitJob(input: { capability: "ai-captions", groupId: "podcast", payloadRef: "ref-1" }) {
    jobId status hardwareOwner reason
  }
}
```

An org that did not enable `ai-inference/v1` has no `Compute*` types: `{ computeCapacity }` is a
validation error there.

## Adding a schema module (plugin authors)

Create `plugins/<your-plugin>/graphql.mjs` next to `interface.mjs`. The directory name is the
plugin id, or the part before the first `-` (`tables-native` lives in `plugins/tables`).

```js
export const schemaModule = {
  interface: 'notes/v1',

  // SDL. Prefix type names with the capability. Add root fields by extending Query/Mutation.
  typeDefs: `
    type NotesNote implements Node { id: ID!  title: String!  body: String }
    extend type Query { notes(limit: Int): [NotesNote!]! }
    extend type Mutation { notesCreate(title: String!): NotesNote! }
  `,

  // Every root field needs an entry; a missing one stops startup. A value is "authenticated",
  // a grant name (cap-* or ai-*), or a function (args, ctx) => grant name.
  access: {
    'Query.notes': 'cap-notes-read',
    'Mutation.notesCreate': 'cap-notes-edit',
    'Node.NotesNote': 'cap-notes-read',     // required for each node type
  },

  // `provider` is the plugin the registry resolved for this interface.
  resolvers: ({ provider, ids }) => ({
    Query: { notes: (_p, { limit }) => provider.notes.list({ limit }) },
    Mutation: {
      notesCreate: (_p, { title }, ctx) => provider.notes.create({ title }, { actor: ctx.viewer.id }),
    },
  }),

  // Global ids: base64url("notes.note:<local id>"). The gateway fills `id` for you from
  // `localId` (default `obj.id`) and routes node(id) to `load`. Return null when not found.
  nodes: {
    NotesNote: { prefix: 'notes.note', load: (localId, { provider }) => provider.notes.get(localId) },
  },
};
```

Rules the gateway enforces at startup, each with a message that names the module:

- type and root-field names are unique across modules; a schema module extends only `Query`,
  `Mutation` and its own types;
- every root field has an access rule and a resolver; every `access` key names a field the module
  declares;
- types implementing `Node` appear under `nodes` and have a `Node.<Type>` rule.

Things the gateway does for you, so resolvers do not:

- **Access.** Never check `cap-*` grants in a resolver. For finer row-level rules, check and
  throw `GatewayError('FORBIDDEN', 'Access denied')`.
- **`ai-*` grants.** The gateway requires the viewer to belong to `args.groupId` (or
  `args.input.groupId`) and that group's grant to be on. Name the argument `groupId`.
- **Errors.** Throw `GatewayError(code, message)` (from `packages/gateway/src/errors.mjs`) for
  messages the caller may see. Anything else becomes `Internal error (ref: ...)`. Map your
  provider's caller-caused errors (validation, not found) to `GatewayError`; let upstream
  failures through unchanged.
- **N+1.** `ctx.loader(name, batchFn).load(key)` batches calls made in the same tick and caches
  per request. `batchFn(keys)` returns one value per key, in order (an `Error` instance rejects
  just that key).
- **Cost.** Name list-size arguments `limit` or `first` so the cost estimate sees them.
- **Privacy.** Do not expose tokens, node endpoints, member identifiers or free-text provider
  errors. See `plugins/compute/graphql.mjs`, which returns a fixed sentence per job status.

Resolver context (`ctx`): `viewer`, `principal` (roles, silos, capabilities from the policy),
`policy`, `aiGovernance`, `usageSink`, `providers`, `ids`, `loader`, `requestId`.

## Adding a link module

When a field spans two capabilities, put it in `plugins/<x>/graphql-links.mjs`:

```js
export const linkModule = {
  requires: ['projects/v1', 'forum/v1'],
  typeDefs: `extend type ProjectsProject { forumCommunity: ForumCommunity }`,
  access: { 'ProjectsProject.forumCommunity': 'cap-forum-read' },   // guard the added field
  resolvers: ({ providers }) => ({
    ProjectsProject: { forumCommunity: (project) => providers['forum/v1'].forum.communityFor(project.id) },
  }),
};
```

It loads only when both interfaces are enabled and each has a schema module; otherwise the field
does not exist and `gateway.describe().skipped` says why. A link module may extend any enabled
type; the owning module's types stay untouched.

## Testing a module

`packages/gateway/test/helpers.mjs` builds a gateway from real plugins with in-memory stores;
`setup({ schemaModules: [yourModule] })` and `run(gw, query, viewer)` are enough for most tests.
To check composition and the HTTP layer, see `apps/api/test/graphql.test.mjs`.

# files/v1

A group's shared folder space: list, stat, read, write, mkdir, move, delete,
share a path to a group, read the quota, export a manifest, and get a WebDAV
URL so desktop and mobile clients can mount the space.

- `interface.mjs`: the contract, `FilesError`, path validation.
- `conformance.mjs`: `runFilesConformance(test, makeProvider)`. Capabilities a
  provider reports false are skipped with its own stated reason, and the suite
  checks the refusal path (`unsupported`) instead.
- `graphql.mjs`: `schemaModule` for the gateway. Grant: `cap-nextcloud`.
  Spaces are visible only to members of their groups.

Providers: `plugins/nextcloud/adapters/files-adapter.mjs` (Groupfolders over
OCS, content over WebDAV, group shares over files_sharing OCS). Tested against
`fake-nextcloud.mjs`.

Known gaps in the Nextcloud adapter: writes are made by one service account,
so `actorAttribution` and `createParents` are false and refused when asked.
Not verified against a live Nextcloud: PROPFIND property names on NC 33/34 and
the OCS share permission bitmasks.

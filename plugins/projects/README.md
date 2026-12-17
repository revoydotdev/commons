# projects/v1

The projects a member belongs to, their members with tiers (`chair`,
`active`, `observer`), the ids of what a project links to (folder, boards,
chat room, calendars, wiki), and boards with cards in columns.

- `interface.mjs`, `conformance.mjs`, `graphql.mjs` as for the other
  interfaces. Grant: `cap-nextcloud`. Projects are visible to members only;
  observers read boards but cannot change them.
- The link ids are the ids the `files/v1`, `chat/v1` and `calendar/v1`
  providers use, so a gateway link module can join the capabilities without
  this interface knowing about them.
- Out of scope: creating projects and changing membership or tiers. The silo
  runner and the portal own those; this interface has no write methods for them.

Provider: `plugins/nextcloud/adapters/projects-adapter.mjs`. A project is a
`proj-<slug>` group; boards are Deck boards (columns are stacks); links are
found by the platform's naming convention (the board, room and wiki named like
the project's group folder), with `config.links[slug]` to override. If a
project is renamed in only one place, that link becomes null rather than
guessed. Not verified against a live Nextcloud: the 404 for an unknown group,
the service account's read access to every board, and Deck `reorder` semantics.

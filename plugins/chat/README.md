# chat/v1

Group chat rooms, text messages and call status. Not media: nothing in this
interface joins, records or relays audio or video.

- `graphql.mjs`: grant `cap-nextcloud`; rooms are visible to members of their
  groups. `chatPost` is refused when the provider cannot attribute a message to
  the viewer.
- Provider: `plugins/nextcloud/adapters/chat-adapter.mjs` over the Talk OCS
  API. Posts are made by one service account, so `actorAttribution` is false
  and an `actor` is refused; as a result `chatPost` refuses on this provider.
  Reading messages and call status work.
- Not verified against a live Talk: group participants appearing as
  `actorType: groups`, `hasCall` and `callStartTime` on the room list, and the
  in-call participant list.

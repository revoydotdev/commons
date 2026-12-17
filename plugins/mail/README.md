# mail/v1

Shared mailboxes assigned to members, send-as with a reply relay, inbox
metadata, and listserv membership. The contract lives in `interface.mjs` and is
independent of any mail server; the plugin manifest is `plugin.mjs`.

- Send-as: the message leaves from the shared mailbox with
  `Reply-To: reply+<token>@<relay domain>`. The token records which member sent
  it, and `resolveReply(address)` maps a reply back.
- Authorisation is in the provider: `actor` must be assigned to the mailbox.
  The GraphQL module (`graphql.mjs`, grant `cap-mail-admin`) maps every refusal
  to "not found".
- Messages are read-only metadata plus a preview.

`adapter.mjs` composes: JMAP (Stalwart) for reading, the configured outbound
transport (Mailgun HTTP API) for sending, `plugin.mjs` for the reply address
format, and three ports for the portal's own tables (`assignments`,
`relayStore`, `listserv`). `fake-mail.mjs` has in-memory ports and a fake JMAP
and Mailgun server for tests. The hosted relay is the Mailgun entry already in
the plugin's sovereignty block (optional, off by default); the adapter adds no
other external service.

Not done: database-backed ports (the portal wires those), message bodies and
attachments, mailbox provisioning. Not verified against a live Stalwart or
Mailgun: shared-mailbox JMAP accounts with a service token, urlencoded Mailgun
bodies with `h:` headers.

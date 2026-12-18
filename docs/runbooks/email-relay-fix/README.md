# email-relay-fix — reply+UUID@ inbound routing

## Bug

External replies to `reply+{requestId}@${ORG_DOMAIN}` are delivered to Mailgun
(the catch-all route) and POSTed to the inbound webhook, but they disappear
from both:

1. **Portal Admin Email UI** — `email_inbox.recipients` stores the literal
   `reply+UUID@` address, which never matches any row in
   `admin_email_assignments`, so `listMessages`' recipient filter excludes it.
2. **Stalwart IMAP mailbox** — the LMTP injection in
   `deliverInboundToMailbox` passes the raw `reply+UUID@` recipient as RCPT TO,
   which Stalwart rejects with `"Mailbox does not exist"`.

The original "from" mailbox of the admin-sent thread (for example
`support@${ORG_DOMAIN}`) is the only sensible routing target on the reply hop,
but it is not stored anywhere — `email_history.metadata` only holds
`requestId` + `recipientCount`.

## Backfill

See `backfill.sql`. For an existing missing reply, the backfill makes the inbox
row visible to admins assigned to the original mailbox and adds `fromAddress`
to the originating history row's metadata:

- `email_inbox` row `<inbox-row-id>` -> `recipients = ["support@${ORG_DOMAIN}"]`
- `email_history` row `<history-row-id>` -> `metadata` gains `fromAddress`
  for completeness
- The stored body is re-injected into Stalwart via LMTP to the original mailbox
  so it appears in the IMAP mailbox too.

The SQL file uses literal placeholder mailbox/request values; replace them with
the affected installation's values before use.

## Deploy

1. Apply the two file changes from `server-files/` upstream on the dev box.
2. Build + deploy the new `server-builds/` bundle to `${COMMONS_HOST}` as usual.
3. No DB migration needed — `email_history.metadata` is JSONB, new key is
   additive; `admin_email_assignments` is unchanged.
4. The backfill SQL is one-shot; run it only when recovering a stranded reply.

## Test plan

- Send `external@example.org` -> `support@${ORG_DOMAIN}`, reply from the portal
  Admin Email UI (choose `From: support@${ORG_DOMAIN}`), then reply from
  `external@example.org` to the generated `reply+UUID@${ORG_DOMAIN}` address.
- Verify: new `email_history` row has `metadata->>'fromAddress' = 'support@...'`.
- Verify: new `email_inbox` row has `recipients = ['support@...']`.
- Verify: Stalwart log shows `Delivery completed` (not "Mailbox does not exist")
  for the inbound LMTP hop.
- Verify: reply visible in the portal Admin Email UI under the admin account.
- Verify: reply visible via IMAP in the `support@${ORG_DOMAIN}` mailbox.

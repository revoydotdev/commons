-- Backfill for a stranded reply+UUID@ inbound message.
-- Applied once on the affected deployment; kept here for reference and replay parity.
-- Replace the placeholder mailbox, request id, and row ids before running.

-- Make the existing reply row visible to admins assigned to the originating mailbox.
UPDATE email_inbox
SET recipients = '["support@example.org"]'::jsonb
WHERE id = <inbox-row-id>
  AND recipients @> '["reply+<request-id>@example.org"]'::jsonb;

-- Backfill fromAddress on the originating admin-sent message so any future
-- replies that arrive against this requestId route to the right mailbox even
-- without redeploying the patched admin.controller.js.
UPDATE email_history
SET metadata = COALESCE(metadata, '{}'::jsonb) ||
               '{"fromAddress":"support@example.org"}'::jsonb
WHERE id = <history-row-id>
  AND metadata->>'requestId' = '<request-id>';

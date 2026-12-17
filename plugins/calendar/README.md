# calendar/v1

Group calendars and their events: list, create, patch, delete, and invite
attendees. Times are ISO 8601 UTC for timed events and `YYYY-MM-DD` (end
exclusive) for all-day events.

- `graphql.mjs`: grant `cap-nextcloud`; calendars are visible to the groups
  they are shared to.
- Provider: `plugins/nextcloud/adapters/calendar-adapter.mjs` over CalDAV.
  Group sharing is read from the `oc:invite` share list. Invites hand the event
  to Nextcloud scheduling, which needs an organizer address, so `invites` is
  false (and refused) without `organizerEmail`.
- Recurring events are read as masters and not expanded; updating or deleting
  one is refused so the rule is never lost. Updates rewrite only the properties
  they change, keeping alarms and custom properties.
- Not verified against a live Nextcloud: the share markup, that scheduling
  actually sends the mail (the fake only records the ATTENDEE lines), and
  server-side time-range filtering (filtered again client side).

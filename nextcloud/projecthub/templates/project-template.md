# Project Hub Template

Structure for a project collective's landing experience.

## Landing Page (Readme.md)

Keep the landing page minimal — the collective's name already renders as the
page header, so the Readme must **not** repeat it as a `# Heading`. The Readme
holds only the one-or-two-sentence project description, which appears directly
below the header.

The Basecamp-style tool cards (Docs & Files | Talk | Tasks on top, Forms |
Calendar below) are injected automatically by the ProjectHub app
(`projecthub-widgets.js` + `GET /apps/projecthub/links/{id}`) — nothing needs
to be embedded in the markdown for them to appear. Links resolve by naming
convention:

- **Docs & Files** — groupfolder mounted at the collective's name (falls back
  to the collective's own folder)
- **Talk** — room named `{Name} – Chat`
- **Tasks** — Deck board titled `{Name}` (the group-ACL'd one)
- **Forms** — the Forms app
- **Calendar** — the Calendar app (each group's calendar is shared to its
  `proj-*` group)

## Optional subpages

Additional section pages (created by `setup-collective.sh`) are still useful
for embedded, in-context views:

1. **To-dos** — embed the project's Deck board URL. Use inline task lists
   (`- [ ] Task`) for quick items.
2. **Schedule** — embed the project's Calendar view URL.
3. **Docs & Files** — name the page "Docs & Files" exactly — the file browser
   widget will auto-inject.

## How to embed content

In any page, use the Smart Picker:
- Type `/` to open the picker
- Search for a Deck board, Talk room, or Calendar
- Select it — it will render as an interactive widget inline

Or paste URLs directly:
- Deck board: `/cloud/apps/deck/#/board/{id}`
- Talk room: `/cloud/apps/spreed/#/conversation/{token}`
- Calendar: `/cloud/apps/calendar/`
- Files folder: `/cloud/apps/files/files/?dir=/.Collectives/{name}`

## Inline task lists

Create quick to-do items directly in any page:

- [ ] Example task one
- [ ] Example task two (assign via @mention)
- [x] Completed task

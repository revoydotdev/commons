# Commons Project Hub (Nextcloud app `projecthub`)

A Basecamp-style workspace for project groups inside Nextcloud, built with **Vue 3** and
Nextcloud **Collectives**. It replaces the default dashboard for members with a cards landing
page for their project groups, and injects project workspaces (collective pages and files,
Deck boards, Talk rooms and group calendars) into the group pages.

## Features

- **Home dashboard** — a card grid of the signed-in user's project groups, with categories,
  pinned/featured/lead projects, recent visits, a search entry point and an optional
  events/calendar panel.
- **Collectives-backed workspaces** — each project group maps to a Nextcloud Collectives
  collective (pages and files), plus optional Deck, Talk and Calendar resources resolved by
  the configured naming conventions.
- **Group pages** — file-browser widgets and quick links are injected into the group's
  Collectives page so the wiki-style project workspace stays in one place.
- **Membership and participation** — members see the group's active tier and can request
  participation or step back; writes are verified through the portal API (HMAC-authenticated
  loopback call).
- **Notifications and digests** — per-user notification levels (email, in-Nextcloud),
  email reply posting on Deck boards, meeting reminders, and Talk invitation emails.
- **Admin tools** — group/category management for global admins, group option pages, and a
  contacts sync that mirrors active members into read-only address books.

## Architecture at a glance

- `lib/` — PHP backend for Nextcloud 33–34: controllers, services (policy/rule classes are
  pure and unit-testable), mail templates, background jobs and repair steps.
- `src/` — Vue 3 single-file components (with `@nextcloud/vue` and Vite), organized by entry:
  home, redirect, bar, search, options, schedule.
- `templates/` and `css/` — server-rendered shell templates and theme-aware styles.
- `tests/` — Node `node:test` suites plus small PHP harnesses under `tests/php/` for the pure
  policies (no Nextcloud runtime required); Vitest covers the Vue tests.
- `l10n/` — translations (app id `projecthub`, namespace `ProjectHub`).

## Configuration

All settings are stored as Nextcloud app config under the `projecthub` app id. Configure
them with `occ config:app:set projecthub <key> --value=<value>`.

| Key | Default | Purpose |
| --- | --- | --- |
| `portal_url` | `http://127.0.0.1:5000` | Loopback base URL of the portal API used for membership/participation calls and the login/intent handoff. |
| `portal_members_secret` | *(empty)* | Shared HMAC secret for the portal membership API. Required when membership writes are used. |
| `public_base_url` | `https://example.org` | Public base URL used to build links in emails and notifications (the request host is never used; `www.` and non-https values are ignored). |
| `categories` | `[]` | Ordered JSON list of the home-page group categories, each `{ "key": "…", "label": "…" }`. Empty config falls back to a single `other` (“Other groups”) bucket; configured lists always keep `other` as the default bucket. |
| `lead_projects` | `[]` | JSON list of project group ids (or names) shown as lead projects first in their category. |
| `featured_projects` | *(empty)* | JSON list of featured project ids for the home page. |
| `private_projects` | *(empty)* | JSON list of project ids hidden from non-members. |
| `archived_projects` | *(empty)* | JSON list of archived project ids excluded from active listings. |
| `admin_group` | `org-admins` | Name of the Nextcloud/LDAP global-admin group. Members of this group manage all groups and categories (`legacy-superadmin` is also accepted during migration). |
| `contacts_owner` | `org-contacts` | Group whose address book is the read-only mirror of active project members. |
| `email_mode` | `off` | Portal-to-Nextcloud email delivery mode (`off` or enabled values understood by the portal). |
| `email_reply_mode` | `off` | Enables posting email replies onto Deck board cards through signed reply tokens. |
| `meeting_reminders` | `on` | Enables background meeting reminder notifications (`on`/`off`). |
| `live_event` | *(empty)* | Optional live-event banner JSON shown on the home page. |
| `resources.<collectiveId>` | *(empty)* | Per-collective JSON overrides for linked Deck board, Talk room and calendar URIs. |

Org-specific domains in examples and fixtures use `example.org`; there is no built-in
organisation URL, logo, taxonomy or member list.

## Development

Requires Node.js (for the Vue 3/Vite frontend) and PHP 8.3+ with Nextcloud 33–34 for the app
runtime. See `package.json` for the `build`, `dev` and test scripts; the pure PHP policy
harnesses can be run standalone with `php tests/php/<name>.php`.

## License

Copyright (c) SL Revoy / Commons contributors.

Licensed under the **GNU Affero General Public License v3.0 or later**
(AGPL-3.0-or-later). See [LICENSE](LICENSE) for the full text. All public Commons code is
distributed under AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

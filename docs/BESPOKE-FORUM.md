# Lemmy as the forum, and what a native forum would take

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Status: design note, not an implementation. `forum/v1` (interface, conformance
suite, Lemmy adapter, GraphQL module) exists and passes against a fake Lemmy.
No native provider exists. Effort figures and usage numbers that need a real
deployment's history are left as `FILL` markers.

## What the forum is used for

Read from the patch series and configuration, not from usage data. The
members-only forum is a set of topic areas ("communities" in Lemmy, renamed
"forums" in the UI by `ui/forum-terms.py`). Members subscribe to areas, post
(markdown, optional link, optional uploaded image), reply in threads, and sort
by oldest, newest or most active. Moderators remove posts and comments, lock
threads and manage roles. A new area is requested through the portal, not
created by members. Admin accounts are added as moderators of every area by a
timer. Sign-in is single sign-on only: nobody has a Lemmy password, and no mail
is sent.

What the deployment switched off or hid, which says what it does not need:
federation, downvotes, email verification, captcha, the hot/scaled/top sort
modes, the site info box, the community picker on the new-post form, the NSFW
checkbox.

How much it is used, by how many members, and which features matter to them:
<!-- FILL: active posters and readers per month, posts and comments per month, share of members who ever subscribed, whether anyone uses image uploads, private messages, search or the inbox -->

## What keeping Lemmy costs

| Cost | What it is |
|---|---|
| Two codebases to track | Lemmy (Rust backend) and lemmy-ui (Inferno, a React-like library). Versions must move together: `LEMMY_VERSION`, the lemmy-ui tag in `ui/build.sh`, `theme/build.sh` (Bootstrap and Sass pins) and `test/docker-compose.yml`. The plugin's version pin allows 0.19.x only. |
| A patch series to rebase | Nine patches against lemmy-ui. `community-composer.patch` is about 2,000 lines, most of it a regenerated lockfile plus a tiptap editor. Each upstream release can break hunks in `navbar`, `post-form`, `create-post-community`, `sort-options` and `home`. `git apply --check` fails loudly; fixing it is manual. <!-- FILL: hours per past rebase --> |
| Settings that live in the database | `private_instance`, `federation_enabled`, `registration_mode` and the theme are `local_site` columns, not config. A database rebuild resets them to defaults, and the default is a world-readable forum. `infra/apply-site-settings.sh` reasserts them on every start and fails the unit if it cannot. |
| A second identity system | The SSO bridge creates a Lemmy account on first visit and mints a session. Lemmy JWTs have no expiry and cannot be revoked, so the real perimeter is nginx `auth_request` on every route. Two things must agree: the perimeter and Lemmy's own privacy flag. |
| A moderator sync | Lemmy does not make site admins moderators of new communities, so a timer does it every five minutes. |
| pict-rs | A third service for uploaded images, with its own port, volume, uid and API key. |
| A federation surface that is off, not absent | Lemmy is a federated server. With federation disabled the ActivityPub routes stay out of the way, but the flag is read at start-up, and the code, the dependencies and the CVE exposure of that stack are still there. |
| i18n | The UI strings are renamed in English only; other locales fall back to English for added keys and still say "community". |
| No exit by API | Lemmy's per-member export covers settings, follows, blocks and saved items. It does not export what a member wrote. The exit is a Postgres dump plus the pict-rs volume, or `exportAll()` from the adapter. |

What Lemmy gives for that: a working, maintained forum with markdown,
threading, moderation tools, an inbox, search, RSS and many locales.

## What a native `forum/v1` provider could be

A `forum-native` plugin, `kind: 'bespoke'`, that passes the same conformance
suite. Sketch, not a commitment:

- **Storage.** Four tables in the deployment's Postgres: communities, posts,
  comments and a moderation log, with a full-text index on posts and comments.
  Migrations follow `plugins/tables/migrations`.
- **Identity.** Authorship is the portal member id. There is no second account,
  no SSO bridge, no unrevocable token, no nginx `auth_request` for the forum
  routes beyond the portal's own session check. `capabilities()` can report
  `actingAs: true`, which the Lemmy adapter cannot.
- **Moderation.** Roles are access grants (`cap-lemmy` to read and post,
  `cap-lemmy-moderate` for removal, locks and bans), checked by the gateway
  before a resolver runs. The admin-moderator sync disappears.
- **Notifications.** A digest of new posts in subscribed areas and replies to
  a member's comments, sent through the existing mail send path
  (`plugins/mail`, and the listserv module in `modules/webmail` for the
  broadcast case), with per-member opt-out. This is the one feature members of
  the Lemmy forum do not have today, because mail is off there.
- **Images.** Store through a files provider (`files/v1`, not yet defined) or
  refuse uploads at first.

### Could it reuse `tables/v1`?

Partly, and not for the hot path.

- **Communities** are a small, admin-edited list. They fit `tables/v1`: a few
  text fields, a boolean, audit trail and CSV export for free.
- **Posts and comments** do not. `tables/v1` filters on equality, ranges and
  `in`, which is enough to fetch one community's posts or one post's comments.
  It has no threaded ordering, no counters, no full-text search, no
  per-community access rules, and every write goes through generic row
  validation. Comment trees and "most active" ordering want purpose-built
  queries.
- **Conventions are worth reusing:** audit entries, optimistic concurrency for
  edits, and a CSV and JSON export that is part of the conformance suite.
  A native provider should adopt those without going through the tables API.

## Per-feature verdicts

| Feature | Verdict | Reason |
|---|---|---|
| Communities, subscribe | Replace | Small data. Subscription is a join table. |
| Posts, threaded comments, markdown | Replace | The core of `forum/v1`; the interface already fixes the semantics. |
| Sorts: oldest, newest, most active | Replace | Three orderings, one query each. Lemmy's hot, scaled and top ranking is already hidden. |
| Moderation: remove, lock, ban, roles | Replace | Maps to grants plus a moderation log. Reports can follow (`reports` capability). |
| Single sign-on bridge, JWT handling | Drop | Disappears when authorship is the portal member. |
| Admin-moderator sync | Drop | Replaced by a grant check. |
| Upvotes | Defer | Downvotes are off; whether members use upvotes at all is unknown. <!-- FILL: do members use votes --> |
| Downvotes, scaled and controversial ranking, NSFW | Drop | Already disabled or hidden. |
| Federation, ActivityPub | Drop | Already off and declared an optional external service. The forum is members-only by contract. |
| Image upload (pict-rs) | Defer | Needs a files provider and thumbnails; start by allowing links only. |
| Link metadata fetch | Drop | A native forum need not contact posted URLs from the server. |
| Search | Defer | Postgres full-text search is cheap once the schema exists. |
| Inbox, mentions, private messages | Defer | Reply notifications by mail first. Private messages duplicate mail. |
| RSS and Atom feeds | Defer | Members-only feeds need tokens; only if members ask. |
| Locale coverage | Defer | Native starts in the portal's languages. |
| Rich editor (tiptap composer) | Keep the idea | A markdown editor is portable; the Inferno implementation is not. |
| Theme tokens | Keep the idea | Brand colour, font and radius as configuration carry over to the portal's design tokens. |

## Recommendation

Keep Lemmy for now, behind `forum/v1`, and do not start a native port until
three things are known: how much the forum is used, whether anyone depends on
a Lemmy feature the deployment has not already disabled, and what the next
Lemmy release does to the patch series.

Reasons. The forum is a bounded product: threaded text with moderation. That
part is easy to write and the interface now pins its behaviour with 17
conformance tests, so a native provider can be proven equivalent without
touching callers. The cost of Lemmy is not the forum, it is the perimeter
around it: a second identity system, database-held privacy settings, a patch
series and a federation stack that is switched off. A native provider removes
all four.

But a native forum is still a product to maintain, including spam handling,
accessibility and mobile layout, and the existing one works. The honest trigger
for porting is a rebase that costs more than the port would, or a Lemmy
release that drops the 0.19.x API the adapter wraps. Until then the
investment that pays regardless is what this change delivers: the interface,
the conformance suite, an exit path that does not depend on Lemmy, and a
patch series that builds from configuration instead of one organisation's
wording.

Effort for a native provider with parity on the verdicts marked Replace:
<!-- FILL: engineer-weeks for schema, provider, conformance, UI in the portal, data migration from Lemmy, and a cut-over rehearsal -->.
Data migration from Lemmy is a one-off script over `exportAll()` or the
database; authorship maps through the Lemmy account name, which the SSO bridge
derives from the member's directory uid.

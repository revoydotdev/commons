# Should learning be native? Moodle, and what replacing it would take

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Status: design note, not an implementation. It answers "can we stop running Moodle?" per
feature, the way `docs/BESPOKE-NEXTCLOUD.md` does for Nextcloud. The interface it refers to,
`learning/v1`, exists (`plugins/learning/interface.mjs`, `conformance.mjs`) with Moodle as its
only provider. Effort figures are left as `FILL` markers because they depend on who builds it.

## What is asked of a learning system

The requirements that led to Moodle, restated generically:

1. Anyone can read a course without an account (public, read-only preview).
2. Members sign in with their existing account and get saved progress in the courses they enrol in.
3. Discussion tied to a course.
4. Interactive content (H5P-style) and quizzes.
5. Completion tracking, and optionally a certificate.
6. The content stays under the community's control: it can be exported in a form another system
   can read, and the system runs on the community's hardware.

What members actually use is a fact about a deployment, not about the platform. Before deciding,
count it: <!-- FILL: number of courses, enrolled learners, active in the last 90 days; which
activity types (page, forum, quiz, assignment, H5P, certificate) have any use -->.

## What Moodle costs to keep

| Cost | Detail |
| --- | --- |
| A second application stack | PHP 8.3, Apache, PostgreSQL 17 and a cron container, separate from the Node and Postgres the rest of Commons runs on. Its own backups (`backup-moodle.sh`), its own patching. |
| A theme fork | Four forked Boost files (layout, front page, navbar, footer) re-diffed against Boost on every Moodle move. The alternative (CSS hiding) was rejected; the fork is the cheaper honest option. |
| Plugin pins | Three third-party plugins pinned by commit. Each must declare support for the next Moodle before an upgrade can happen, and a plugin that lags blocks the upgrade. |
| Upgrade cadence | Moodle ships security releases on a fixed schedule and LTS lines roughly every two years; the pin and the theme re-diff move together. Estimated: <!-- FILL: operator hours per release, from the first two upgrades --> |
| Outbound-call surface | Moodle phones home in several ways by default (update checks, H5P hub, registration, MathJax CDN). Each is switched off by `configure.php` and `config.php`; each new release can add one. Someone has to re-verify. |
| Identity glue | LDAP auth, so a password is typed into a second login form and there is no shared session. A native provider would use the portal session. |
| Admin load | A second admin UI with its own roles, caps and settings pages, for a handful of course authors. Estimated: <!-- FILL: admin hours per month --> |
| Two data models | Course and enrolment state live in Moodle; groups and roles live in the directory. The adapter reads Moodle; nothing reconciles Moodle enrolment with group membership yet. |

What Moodle gives in return is large and mostly not worth rebuilding: a gradebook, a question bank
with many question types, backup and restore, accessibility work, an H5P runtime, SCORM, LTI,
a mobile app, and a decade of security review.

## What a native `learning/v1` provider could be

Not a Moodle clone. A provider that satisfies the interface as it stands (courses, guest preview
flag, enrolment, completion state, export) and composes pieces Commons already has or plans:

| Piece | Built from |
| --- | --- |
| Course, section and page content | Markdown or HTML pages stored as rows in `tables/v1` (tables: course, page, enrolment, completion event) with files in `files/v1` |
| Guest preview | a boolean on the course row; the public read route does not need a session |
| Enrolment | a table keyed by directory uid and course; groups from the identity adapter can enrol a whole group |
| Discussion | `forum/v1` (a Lemmy community per course) or a comment table |
| Completion | append-only events (page viewed, quiz passed, assignment marked) folded into the `completionState` shape |
| Interactive content | an H5P player that renders `.h5p` packages from `files/v1`; authoring stays outside |
| Quizzes | a small question set (single/multiple choice, short text) scored server-side; no question bank |
| Export | a documented zip (JSON + Markdown + media) as an `exportCourse` format; `.mbz` import would be a separate, optional importer |
| Certificates | defer |

## Verdicts per feature

| Feature | Verdict | Why |
| --- | --- | --- |
| Public guest preview of a course | Replace | Trivial natively; Moodle's version needs site-level and per-course settings that interact (`autologinguests`, guest enrolment) |
| Enrolment and saved progress | Replace | Small tables plus events; the identity link is simpler than LDAP-into-Moodle |
| Page and lesson content | Replace | Markdown pages in the portal's own editor; no reason to need PHP for this |
| Course discussion | Replace, via `forum/v1` | The forum plugin already exists; a second discussion engine is duplicate |
| Completion tracking | Replace | An event log; the interface already fixes the shape |
| Course export | Replace (own format), Keep (`.mbz`) | The community owns its format; keep `.mbz` export on the Moodle path while it runs |
| H5P playback | Defer | The player is JavaScript and can be embedded, but H5P authoring, library management and the content-type ecosystem are a product. Embed the official player and accept uploaded packages |
| Quizzes and question bank | Defer | A small native quiz is cheap; the question bank, shuffling, attempts and grading policies are not |
| Gradebook, rubrics, marking workflows | Keep (Moodle) or drop | Only worth building if human-marked assignments are in real use |
| SCORM, LTI, mobile app | Keep (Moodle) or drop | Large, external standards; build only on a concrete demand |
| Certificates | Defer | Layout and verification are a design problem; the Moodle plugin works while Moodle runs |
| Accessibility conformance | Keep as a requirement | A native provider must meet it from the first release; Moodle's track record is part of what is being given up |

## Recommendation

Keep Moodle for now, behind `learning/v1`, and do not start a native provider yet.

Reasons: the interface is read-mostly and small, so replacing Moodle later is not blocked by
keeping it today; the features that make Moodle expensive to replace (question types, H5P
authoring, gradebook, accessibility review) are exactly the ones a small community is least likely
to use; and the features that are cheap to replace are the ones that are also cheap to keep.

Revisit when one of these is true, measured rather than guessed:

1. The usage count above shows that only pages, discussion and completion are used. Then a native
   provider is a few weeks of work and removes a whole stack: <!-- FILL: effort estimate -->.
2. Moodle upgrade work exceeds the budget in two consecutive releases.
3. Moodle's outbound-call surface grows faster than it can be audited.
4. A hosted or shared-session requirement makes the LDAP second login unacceptable.

If the native route is chosen, do it in this order: native provider for guest preview, enrolment
and completion events behind the existing conformance suite (it should pass unchanged apart from
the fixture loader); pages in the portal editor; `forum/v1` for discussion; embedded H5P player.
Run it beside Moodle with `capabilityProviders` choosing one provider per deployment, migrate
course by course through the `.mbz` or a one-off converter, and retire the Moodle stack only after a
verified export of every course. Effort: <!-- FILL: weeks, by phase -->.

Do not build: a gradebook, a question bank, SCORM or LTI support, or a mobile app, unless a
deployment shows it needs one.

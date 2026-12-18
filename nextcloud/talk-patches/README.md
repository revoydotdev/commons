# Talk project-room patch series

A series of patches applied on top of upstream `nextcloud/spreed` (tag `v24.0.3`, the version prod runs on
Nextcloud 34), plus whole-file additions in `overlay/`. App id stays `spreed`. The built `js/` and `css/`
bundles differ, and several patches also change PHP (0003, 0007, 0008, 0015, 0016, 0018, 0021; see each
section). Only conversations the ProjectHub bar recognises as project rooms (`body.ph-app-spreed`, set by
`projecthub/src/bar`) change; every other conversation, and viewports of 600px or narrower, behave as
stock unless a section says otherwise.

## Build (no deploy)

    ./build.sh                 # needs git, node >= 20, npm; output in ./dist/{js,css}
    ./build.sh --tree <dir>    # clone the tag into <dir>, apply series + overlay, stop before npm

- The apply order is **`patches/series`** (one filename per line, `#` comments). `build.sh` fails if a
  listed file is missing or a `patches/*.patch` is not listed, so a stray work-in-progress patch cannot ship
  and a removed one cannot be skipped silently. `git apply --check` runs before each `git apply`.
- `dist/php-files.txt` lists the PHP files the series changes or adds (relative paths, copied under `dist/`).
- `dist/series.json` records what was built: `spreed_tag`, `patches` (name, sha256), `overlay` (path, sha256),
  `series_sha256`, `repo_commit`, `repo_dirty`, `built_utc`.
- `tests/series.test.mjs` (`node --test tests/*.test.mjs`) checks the manifest against the directory and this
  README.

## Deploy

    ./deploy.sh --spreed-patch-only

Builds the series, then on prod: refuses unless the installed spreed version equals the tag and the built
js/css file set equals prod's; backs up `js/`, `css/`, the PHP files it will replace and any previous marker to
`/var/backups/commons-spreed/spreed-assets-before-<stamp>.tgz`; lints each PHP file with `php-legacy -l`; installs
js/css/PHP; reloads `php-fpm-legacy` when PHP changed; bumps the Nextcloud cache buster; probes `/cloud/login`
and `talk-main.js`. Any failed gate restores the backup (and removes or restores the marker).

**Marker.** The deploy installs `dist/series.json` as `<spreed app dir>/commons-patch-series.json` and copies it to
`/var/backups/commons-spreed/series-<stamp>.json`. Read what is live with
`cat /var/lib/nextcloud/apps/spreed/commons-patch-series.json`. It sits inside the app directory on purpose: a Talk
upgrade wipes it together with the patched bundles, so a missing marker means stock. `patches.lock.json` belongs
to upstream and is never written.

**Dirty tree.** The series is built from the working tree. The deploy refuses when `repo_dirty` is true (any
uncommitted change under this directory). Set `ALLOW_DIRTY_SPREED=1` to deploy anyway; the marker then records
`"repo_dirty": true` so the live state is known not to match a commit.

**New bundle files.** The deploy also refuses when the built `js/` or `css/` file count differs from prod's (the
guard against shipping a different Talk build). A patch that adds a bundle changes the count once: name the new
files for that one deploy, e.g. `SPREED_NEW_FILES="js/noiseGate.js" ./deploy.sh --spreed-patch-only` (first used
for 0076). Each named file must be in the build and not on prod, and the counts must then match exactly.

ProjectHub (`./deploy.sh --projecthub-only`) must be current too: it sets the `ph-app-spreed` body class, serves
the endpoints several patches call, and carries `css/talk.css`.

## Costs and caveats
- Modified bundles no longer match `appinfo/signature.json`, and the marker is an extra file: the code-integrity
  check flags spreed (it already fails by design; projecthub fails it too).
- Any Talk upgrade overwrites the bundles: rebase the series onto the new tag and rebuild
  (`SPREED_TAG=vX.Y.Z ./build.sh`; patch application fails loudly on drift). Add this to the weekly Nextcloud 35
  check.
- ProjectHub provides the first room's context in the HTML initial state so Talk chooses its project layout
  before first render. Client-side room changes still use the context API.

## Authoring rule

A new patch is generated against a tree with **every earlier series entry applied**: run
`./build.sh --tree <dir>`, edit in `<dir>`, `git diff > patches/NNNN-name.patch`, then add it to `patches/series`
and add a `###` section below. A patch generated against stock instead of that tree fails to apply as soon as it
shares a file with an earlier entry. Number new patches above the highest existing prefix, never reuse one.
File overlaps that matter for order:

| File | Patches |
|---|---|
| `CalendarEventsDialog.vue` | 0002, 0003, 0005, 0006, 0007, 0008, 0009, 0011, 0012 |
| `TopBar.vue` | 0001, 0004, 0010, 0012, 0013-recording-button, 0019, 0022 |
| `TopBarMenu.vue` | 0001, 0015, 0019 |
| `RoomController.php`, `groupwareService.ts`, `types/index.ts` | 0003, 0007, (0008) |
| `ParticipantsTab.vue` | only 0017 |
| `lib/Participant.php`, `RoomFormatter.php`, `RoomController.php`, `lib/AppInfo/Application.php` | 0016 (`RoomController.php` also 0003, 0007, 0008; `Application.php` also 0015) |
| `RecordingService.php`, `RecordingController.php` | 0015, then 0018 |
| `RoomFormatter.php`, `RoomController.php` | 0021 after 0016 (and 0003, 0007, 0008 for `RoomController.php`) |
| `PageController.php`, `TalkSession.php` | only 0021 |

Regenerate 0016 and 0018 whenever 0015 changes (they edit lines 0015 touches: `Application.php`,
`RecordingService.php`, `RecordingController.php`).

## Patches

Each section: what it does, files, PHP, overlaps, backing ProjectHub endpoint, tests.

### 0001-project-room-chat-sidebar.patch
- What: project rooms get a TopBar without the avatar/title row, Start call + calendar button centred; at the
  trailing edge full screen is its own icon button and the conversation menu is a labelled "Settings" (cog)
  button instead of the three dots (full screen is no longer inside it; hidden in a call, as upstream). The right
  sidebar gets a `Chat` tab left of `Participants`, always present, opened by default, and cannot be collapsed.
  The main area outside a call shows a "No call in progress" stage instead of the chat; during a call it is the
  normal call view. ProjectHub `css/bar.css` hides the Nextcloud header title area; `css/talk.css` widens the
  sidebar.
- Files: `RightSidebar.vue`, `TopBar.vue`, `TopBarMenu.vue`, `views/MainView.vue`; adds `composables/useProjectRoom.js`.
- PHP: no. Overlaps: `TopBar.vue` (later 0004, 0010, 0012, 0013-recording), `TopBarMenu.vue` (0015).
- Endpoint: ProjectHub room context (initial state, then the context API).
- Tests: `projecthub/tests/talk-project-room.test.mjs`.

### 0002-schedule-meeting-labels.patch
- What: Schedule a Meeting dialog: "Meeting Title", "Description" and "Attendees" share one bold label style above
  their fields (explicit `<label>` + `labelOutside`); title case "Schedule a Meeting". "Add attendees" shows even
  while "invite all" is on, and removing someone from the chips clears "invite all".
- Files: `CalendarEventsDialog.vue`. PHP: no. Overlaps: that file with 0003, 0005-0009, 0011, 0012.
- Endpoint: none. Tests: `projecthub/tests/talk-schedule-calendar.test.mjs`.

### 0003-schedule-meeting-calendars-datetime-repeat.patch
- What: calendar list without the Personal calendar or any archived group's calendar; the room's own group
  calendar is preselected. From/To become separate date and time fields. Repeat: Does not repeat / Daily /
  Weekly / Every 2 weeks / Monthly with optional "Repeat until"; the server adds an RRULE to the builder's ICS
  (DTSTART keeps the organizer's TZID, so repeats hold local time across DST).
- Files: `CalendarEventsDialog.vue`, `groupwareService.ts`, `types/index.ts`, `lib/Controller/RoomController.php`
  (`scheduleMeeting`: new `recurrence`, `recurrenceUntil`).
- PHP: yes (listed in `dist/php-files.txt`; `--spreed-patch-only` lints, backs up, installs, reloads php-fpm).
- Overlaps: 0007, (0008). Endpoint: ProjectHub `GET /apps/projecthub/api/talk-calendars?token=` returning
  `{archived:[uri], project:uri|null}`. Tests: `talk-schedule-calendar.test.mjs`.

### 0004-public-link.patch
- What: "Public link" button in a group's Talk room top bar (project chats only, hidden during a call), shown
  only to global admins (`proj-superadmin`). It creates a separate public conversation `<Group> - Public`, never
  the group's own chat: password required (20 random characters shown once; "New password" rotates it), lobby on
  for non-moderators, the group's lldap groups added as participants, every global admin a moderator. App config
  `projecthub/public_room.<collectiveId>` holds its token; `ResourceResolver::talkRoom()` skips those tokens.
  Guests open the link, enter the password and wait in the lobby until a moderator opens it; Talk does not let
  guests upload files.
- Files: `TopBar.vue` and the new `TopBar/PublicLinkButton.vue`. PHP: no. Overlaps: `TopBar.vue`.
- Endpoint: ProjectHub `GET /apps/projecthub/api/public-room` (`PublicRoomService`; create and password endpoints removed in 1.37.0, see 0050). Tests: `projecthub/tests/public-room.test.mjs`.

### 0005-set-up-meeting-button-text.patch
- What: in project rooms (desktop, no upcoming meeting) the calendar button shows its icon plus "Set Up a
  Meeting" (tooltip and accessible name match). With an upcoming meeting it keeps upstream's "Meeting <time>";
  at 600px or narrower it is icon-only. The dialog title and popover button are renamed to "Set Up a Meeting".
- Files: `CalendarEventsDialog.vue`. PHP: no. Overlaps: that file. Endpoint: none.
  Tests: `talk-schedule-calendar.test.mjs`.

### 0006-schedule-meeting-date-time-grid.patch
- What: From/To dates and times in a 2x2 grid (one column at 600px or narrower).
- Files: `CalendarEventsDialog.vue`. PHP: no. Overlaps: that file. Endpoint: none. Tests: `talk-schedule-calendar.test.mjs`.

### 0007-schedule-meeting-custom-repeat.patch
- What: Repeat gets **Custom**: `Every [1-99] [days|weeks]`. The server builds `FREQ=DAILY|WEEKLY;INTERVAL=n`
  (+ UNTIL) in `MeetingRecurrence` (overlay) and answers 400 for anything else.
- Files: `CalendarEventsDialog.vue`, `services/groupwareService.ts`, `types/index.ts`, `lib/Controller/RoomController.php`.
- PHP: yes. Overlaps: 0003 on the service, types and controller. Endpoint: none. Tests: `talk-schedule-calendar.test.mjs`.

### 0008-schedule-meeting-no-calendar-dropdown.patch
- What: the Calendar dropdown is gone. The project calendar (`/apps/projecthub/api/talk-calendars`) is used; if
  there is none or the lookup fails, the default or first writable calendar is used silently. The server tolerates
  a missing calendar param.
- Files: `CalendarEventsDialog.vue`, `lib/Controller/RoomController.php` only. PHP: yes.
  Overlaps: 0003, 0007. Endpoint: `talk-calendars`. Tests: `talk-schedule-calendar.test.mjs`.

### 0009-schedule-meeting-confirmation.patch
- What: after scheduling, a confirmation dialog (`MeetingScheduled.vue`, overlay) shows the summary and Add to
  Google / Outlook.com / Microsoft 365 / Apple (.ics Blob), Copy link and Copy invitation. Timed invitations show
  UTC first, then a known local time; email uses the recipient's saved zone when available, otherwise the event
  zone; the confirmation and copied invitation use the event zone. All-day shows the date only.
- Files: `CalendarEventsDialog.vue`. PHP: no. Overlaps: that file; uses the overlay.
- Endpoint: the email side is ProjectHub 1.13.0 (`lib/Mail`, `lib/Dav`, `lib/Listeners`) and needs
  `occ config:system:set mail_template_class --value 'OCA\ProjectHub\Mail\TalkInviteEMailTemplate'`
  (rollback: `occ config:system:delete mail_template_class`).
  Tests: `calendar-links.test.mjs`, `invite-timezone.test.mjs`, `talk-invite.test.mjs` in `projecthub/tests`.

### 0010-in-call-top-bar-theme.patch
- What: in project rooms the in-call top bar keeps the light theme (`data-theme-dark` only when `!projectChat`)
  and gets the page surface and a bottom border, instead of near-white text on a white page (1.2:1 contrast). From
  the ProjectHub 1.15.0 contrast audit.
- Files: `TopBar.vue`. PHP: no. Overlaps: `TopBar.vue`. Endpoint: none. Tests: none dedicated.

### 0011-schedule-meeting-narrow-grid-order-and-select-height.patch
- What: at 600px or narrower the 2x2 grid collapses to one column with explicit `order` on all six cells (cells 1
  and 6 had none and jumped ahead). The Repeat select is `border-box` and 34px tall so it lines up with the
  Repeat until input and the Custom `Every` row; the Repeat row is top-aligned with matching label gaps.
- Files: `CalendarEventsDialog.vue`. PHP: no. Overlaps: that file. Endpoint: none. Tests: none dedicated.

### 0012-schedule-meeting-date-line-and-top-bar-wrap.patch
- What: single-day meetings show one date line with a Multi-Day toggle for the end date; the top bar wraps
  instead of overflowing at narrow widths.
- Files: `CalendarEventsDialog.vue`, `TopBar.vue`. PHP: no. Overlaps: both files. Endpoint: none. Tests: none dedicated.

### 0013-recording-button.patch
- What: a "Recording" button in the project room top bar (hidden during a call), rendered only for users
  ProjectHub says can manage recording (global admins and working group chairs). It opens a pane with
  "Automatically record" and "Automatically transcribe"; transcription implies recording and unticking recording
  clears transcription. Server-side prerequisites ProjectHub reports (archive, consent, transcription) are shown
  inline, and a refusal from ProjectHub is shown as its readable reason.
- Files: new `TopBar/RecordingButton.vue`, `TopBar.vue`. PHP: no. Overlaps: `TopBar.vue`.
- Endpoint: ProjectHub `GET/POST /apps/projecthub/api/recording` (`canManage`, `record`, `transcribe`,
  `problem`, `transcribeProblem`). Tests: `projecthub/tests/recording-settings.test.mjs`.
- **Deploy prerequisites (global Talk settings, set once; ProjectHub never writes them and answers 409 until they
  hold):** `spreed recording_archive_owner` (a user with write access to `Admin/Meeting Recordings`),
  `spreed recording_consent` = `2`, and for transcription `spreed call_recording_transcription` = `yes`. Commands
  and the rest of the recording flow: `docs/infra/nextcloud-talk/README.md` (Recording server).

### 0014-recording-consent-disclosure.patch
- What: the pre-join consent text and button in `MediaSettings.vue`. The stock "might include your voice,
  video... Your consent is required" wording becomes the audio-only disclosure ("We're recording the audio so our
  members can listen later...", with the options to opt out, suspend or edit out portions), and the button reads
  "I accept and want to join the call". Talk's call-join API still enforces the consent choice.
- Files: `MediaSettings/MediaSettings.vue`. PHP: no. Overlaps: none. Endpoint: none (room consent flag is set by
  ProjectHub when recording is enabled). Tests: `tests/recording-archive.test.mjs`.

### 0015-recording-central-archive.patch
- What: automatic, audio-only recording stored in one central archive. `AutoRecordingListener` (registered on
  `CallStartedEvent`) starts an **audio** recording when the first consenting participant joins a room whose
  ProjectHub setting `recording.room.<token>` has `record` on. If the start fails (archive owner or folder gone,
  recording server down) it logs the error and posts Talk's own `recording_failed` system message ("The recording
  failed") in the room, because participants were told at join time that the call is recorded. The manual
  `RecordingController::start` is restricted server-side to `proj-superadmin` members, audio only, in rooms with
  recording enabled and consent set to YES (otherwise 403 `admin_only_or_recording_disabled`).
  `RecordingService` stores finished recordings (and transcript/summary outputs) in
  `Admin/Meeting Recordings` of `recording_archive_owner`, never in a participant's files, and fails closed
  (`owner_permission`) when that folder is not usable (`getArchiveFolder()` is the single definition ProjectHub
  also calls). Filenames carry the group and start/end times in `America/New_York`. Talk's room share message
  points at the one archive file; the folder's groupfolder ACL stays admin-only. `TopBarMenu.vue`'s start-recording action now requests audio
  instead of video.
- Files: `lib/AppInfo/Application.php`, `lib/Controller/RecordingController.php`,
  `lib/Recording/AutoRecordingListener.php` (new), `lib/Service/RecordingService.php`, `TopBarMenu.vue`.
- PHP: yes. Overlaps: `TopBarMenu.vue` with 0001. Endpoint: reads ProjectHub app config
  `recording.room.<token>`. Tests: `tests/recording-archive.test.mjs`. Prerequisites: see 0013-recording-button.

### 0016-project-tier-permissions.patch
- What: server-side tiers in project rooms. A room is a project room when a `proj-<slug>` group is an attendee
  (the `proj-superadmin` group and the `<Group> - Public` rooms listed under ProjectHub `public_room.*` do not
  count). The actor's role comes from lldap-mirrored groups: **admin** (Nextcloud admin or `proj-superadmin`)
  gets all permissions (510) and moderator rights, and is the only moderator; **chair** (`chair-<slug>` AND
  `tier-active-<slug>`) gets 502; **active** (`tier-active-<slug>`) gets 500; everyone else (**observer**, plus
  guests, federated and other non-user attendees) is reduced to `CALL_JOIN` (only if upstream would grant it).
  500 differs from 502 by `CALL_START` (2): **only admins and chairs can start calls**. Chairs are not
  moderators.
- Switch: ProjectHub app config `tier_enforcement` (`occ config:app:set projecthub tier_enforcement --value 1`;
  `'1'` = on). Off, missing or unreadable means **upstream behaviour**, as does any room without a project group.
  With the switch on, a failed room-map lookup fails closed: the room counts as governed and everyone but
  admins is reduced to observer.
- Caching: the room map (room id => project slugs, from `talk_attendees` group rows `proj-%`) is cached 300 s
  and dropped at once when group attendees are added or removed or a room is deleted
  (`ProjectRoomMapListener`); admin, `tier-active-<slug>` and `chair-<slug>` member sets are cached 60 s. The
  current user's own groups are read live. So a group change reaches other users' permissions within a minute.
- Payload: `RoomFormatter` adds `commonsProjectRoom` (true when the room is enforced) to every room;
  `RoomController` adds `commonsTier` (`admin|chair|active|observer`, null outside enforced rooms) to the
  participant entries it builds. Both are read by 0017.
- Files: `lib/Participant.php` (`hasModeratorPermissions()`, `getPermissions()`), `lib/Service/RoomFormatter.php`,
  `lib/Controller/RoomController.php`, `lib/AppInfo/Application.php` (registers the listener on
  `AttendeesAddedEvent`, `AttendeesRemovedEvent`, `AttendeeRemovedEvent`, `RoomDeletedEvent`). Overlay:
  `lib/Commons/ProjectTierPolicy.php` (pure decisions), `lib/Commons/ProjectTierResolver.php` (Nextcloud glue),
  `lib/Commons/ProjectRoomMapListener.php`.
- PHP: yes. Overlaps: `RoomController.php` with 0003/0007/0008, `Application.php` with 0015. Endpoint: none (reads
  app config and groups directly). Tests: `tests/project-tier-permissions.test.mjs` (+ `tests/php/project-tier-policy.php`).

### 0017-project-tier-participants-list.patch
- What: the right-sidebar participant list in a project room (`commonsProjectRoom` true) shows only participants
  whose `commonsTier` is admin, chair or active, **plus anyone currently in the call** (`inCall` non-zero), so an
  observer who joins a call is still visible. A participant with no `commonsTier` is hidden unless in the call.
  Non-project rooms and rooms with the switch off show the stock list; while the conversation is not loaded the
  list is empty.
- Files: `ParticipantsTab.vue` (the `participants` computed). Overlay: `src/utils/projectTierVisibility.js`
  (`filterSidebarParticipants`, mirrored by `ProjectTierPolicy::sidebarVisible()`). PHP: no. Overlaps: none.
  Endpoint: none (needs 0016's payload fields). Tests: `tests/project-tier-visibility.test.mjs`.

### 0018-recording-share-admin-only.patch
- What: closes the gap 0015 leaves between the admin-only archive and Talk's chat actions. `shareToChat` returns
  403 `admin_only` unless the caller is a Nextcloud admin or in `proj-superadmin`, and `RecordingService::shareToChat`
  now resolves the file inside `getArchiveFolder()` only (anything else, or a folder, is `InvalidArgumentException('file')`)
  instead of anywhere in the archive owner's home. Stored-recording, transcript and summary notifications go to the
  initiator when that is an admin; otherwise (e.g. a chair's automatic recording) they go to every enabled
  `proj-superadmin` member, since only admins can open the archive and the Notifier would drop it for the chair.
- Files: `lib/Controller/RecordingController.php`, `lib/Service/RecordingService.php`. PHP: yes. Overlaps: both
  with 0015, so regenerate this patch when 0015 changes. Endpoint: none. Tests: `tests/recording-archive.test.mjs`.

### 0019-in-call-recording-toggle.patch
- What: (A) a "Start recording" / "Stop recording" button in the in-call top bar (record-dot icon; while starting
  it shows a spinner and reads "Cancel recording start"). It dispatches the store's `startCallRecording` (audio,
  as 0015) and `stopCallRecording`. Shown only when ProjectHub `GET /apps/projecthub/api/recording` says
  `canManage` AND the user is the room's owner/moderator (0016: the admin is the only moderator, chairs are not;
  the server itself needs `proj-superadmin`, which the client cannot read). It is enabled only when the group's
  `record` setting is on, `recordingConsent` is required for the room and the recording backend exists; otherwise
  it is disabled with the title "Recording is not enabled for this group. Enable it before the call so everyone is
  asked for consent." A running or starting recording can always be stopped. Upstream's Start/Stop entries in
  `TopBarMenu.vue` are removed from the template, so the menu no longer offers a start the server answers with 403.
  (B) a centred, non-modal notice for everyone in the call (guests included) when the room's `callRecording`
  changes: "Recording is on" / "Recording is off" / "Recording failed" with one supporting line, OK button,
  Escape, auto-dismiss after 6 seconds, a newer notice replaces an older one. No notice for OFF to starting or for
  the first value seen. It is rendered once, from `TopBar.vue` while `isInCall`, not from
  `useRecordingStatusSync` (mounted from five roots). The transition rule is `recordingNoticeFor()` in
  `overlay/src/utils/recordingNotice.js` (pure, tested without a build). The notice is not an `NcDialog`/`NcModal` because both trap focus.
- Files: new `TopBar/CallRecordingToggle.vue`, `TopBar/CallRecordingNotice.vue`; overlay `src/utils/recordingNotice.js`;
  `TopBar.vue`, `TopBarMenu.vue`, `store/conversationsStore.js` (a refused start restores the previous status and toasts "Recording could not be started."). PHP: no. Overlaps: `TopBar.vue`, `TopBarMenu.vue`. Endpoint: ProjectHub
  `GET /apps/projecthub/api/recording` (as 0013). Tests: `tests/in-call-recording-toggle.test.mjs`.
- Verify by hand: as a global admin in a group with "Automatically record" on, join a call (recording starts
  itself, notice "Recording is on" for every participant). Click Stop recording: everyone sees "Recording is
  off"; click Start recording again: "Recording is on" after the starting spinner. Turn "Automatically record" off
  and start a fresh call: the button is disabled with the explanatory title. A chair or member sees no button but
  still gets the notices. Known limit: a Nextcloud admin who is a moderator but not in `proj-superadmin` sees an
  enabled button whose start the server refuses (403).

### 0020-participants-floating-window.patch
- What: a Zoom-style floating, always-on-top participants window for use while screen sharing, built on Document
  Picture-in-Picture (Chrome / Edge only; no fallback). The window shows up to 4 tiles (video, or initials when
  video is off or unavailable; display name, speaking ring, mic-off icon) plus a "+N more" row, the participants the
  main call grid lists, most recent speakers first, never the local camera. Controls: mute/unmute (only with the
  `PUBLISH_AUDIO` permission), "Stop sharing" (only while sharing), "Return to call" (focuses the call tab, closes
  the window). Opening: automatically when the local user starts sharing; if the browser refuses
  (`NotAllowedError`: `requestWindow` needs transient user activation and the screen picker can outlast it) a
  "Show participants in a floating window" button appears over the user's own shared screen. A manual button is in
  the in-call bottom bar (collapses into its overflow menu) and a "Show participants" entry is in the screensharing
  menu. Closing: sharing stops (only when sharing opened it), the call ends / `CallView` unmounts, or the user closes
  the window. Unsupported browsers get disabled buttons titled "Floating participants window needs Chrome or Edge."
  Sharing a browser tab also keeps focus on Talk through the Conditional Focus API
  (`CaptureController.setFocusBehavior('no-focus-change')`, feature-detected, wrapped in try/catch, a no-op elsewhere).
  Visibility: while the user shares Talk unmounts the stripe and 5 s later tells the SFU to stop sending those
  videos; each tile with a video holds one `RemoteVideoBlocker` visible count (`increaseVisibleCounter()` on
  acquire, `decreaseVisibleCounter()` on release or unmount; tiles without video never touch it). The count asks for
  the video again, it does not unblock a video the user disabled. Vue scoped styles do not reach another document, so
  the window gets one stylesheet (`PIP_CSS`) and the `PIP_TOKENS` custom properties copied from the bottom bar.
- Files: new `CallView/ParticipantsPip.vue`, `CallView/ParticipantsPipTile.vue`, `composables/useParticipantsPip.ts`;
  overlay `src/utils/participantsPip.js` (pure helpers, tested without a build); `CallView.vue`, `BottomBar.vue`,
  `TopBar/TopBarMediaControls.vue`, `utils/webrtc/simplewebrtc/getscreenmedia.js`. PHP: no. Overlaps: `CallView.vue`,
  `BottomBar.vue`, `TopBarMediaControls.vue`. Endpoint: none. Tests: `tests/participants-pip.test.mjs`.
- Verify by hand (real call, Chrome or Edge, two or more other participants; none of this was run in a browser when
  the patch was written): (1) start sharing a window or tab: the floating window opens by itself, or the over-screen
  button appears if the browser refused, and the button opens it. (2) Tiles show others' video, avatars when video is
  off, the ring follows the speaker, mic-off icon matches, "+N more" appears with more than 4 others. (3) Mute from the
  window matches the main UI; "Stop sharing" stops the share and closes the window; "Return to call" focuses the call
  tab. (4) Open it manually from the bottom bar (and the overflow menu) without sharing: stopping a later share leaves
  it open; closing it with the window X works. (5) Leave the call: the window closes. (6) An observer without
  `PUBLISH_AUDIO` sees no mute button. (7) Firefox shows the disabled buttons with the explanation. (8) Sharing a tab
  keeps Talk focused (Chrome 109+). (9) After 20 open/close cycles the sharer's `RemoteVideoBlocker` counts are back
  at baseline (a remote video stops being sent 5 s after the window closes while sharing).

### 0021-event-rooms-server.patch
- What: server half of "event rooms": a public main room (password, lobby) with N sibling public rooms used as
  breakouts, usable by guests without accounts. Talk's own breakout rooms cannot do this (group rooms, logged-in
  users only) and are not touched. Unlike the project-room patches this applies to **any** conversation whose token
  is in the config, project room or not.
- Config: app config `spreed` key `commons_event_rooms`, a JSON object mapping a main room token to an ordered list of
  sibling tokens. Missing or invalid JSON (or anything that is not an object) means the feature is off and
  upstream behaviour applies everywhere.

      occ config:app:set spreed commons_event_rooms --value='{"kukhd5h7":["d6zwjtd2","t4e8h7he","g5z96bbj"]}'
      occ config:app:delete spreed commons_event_rooms        # feature off

  Run it as the `nextcloud` user (`sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ ...`). Rules
  (`EventRooms::parse`): keys and entries must look like tokens (`[a-z0-9]{4,30}`); the main token listed as its own
  sibling and duplicates are dropped; a token already claimed by an earlier set is dropped from a later one and a
  later set whose main is already claimed is dropped whole (first set wins); a set left with no sibling is dropped.
  A room belongs to a set when it is the main token or one of its siblings. Parsed once per request.
- Payload: `RoomFormatter` adds `commonsEventRooms` to the room payload: `[]` by default, and for a room in a set
  `[{token, name, main}]` for the main room first and then every sibling (names from the room manager; tokens whose
  room no longer exists are skipped). It is set in the participant-level path only, right after `commonsProjectRoom`:
  the SIP / listable / breakout-listing early return, the `!$currentParticipant` return and the lobby early return
  for non-moderators all come first and keep `[]`. So a guest who has not passed the password (no attendee row) and a
  guest still in the lobby never receive sibling tokens. Read by 0022.
- Guest re-entry: a guest's stored room password is removed from the PHP session after a successful join, so a guest
  who goes to a sibling room and comes back fails `verifyPassword` and sees "Failed to join". Two places gate a
  guest on that password and both are changed, with the same helper `EventRooms::guestReentry()`:
  `PageController::guestEnterRoom` (the `GET /call/{token}` page, which shows the password form before any API is
  called; guest-only by construction, the logged-in `pageHandler` branch is untouched) and
  `RoomController::joinRoom` (`POST .../participants/active`; only when `userId === null`, not an authenticated email
  guest, not federated, no live previous session, and `verifyPassword` failed). The helper requires: the room is
  public and in an event set, and this PHP session stored a guest actor id for the room (`spreed-guest-id`, written
  only by `joinRoom` after a verified join) that resolves, through `getParticipantByActor(room, 'guests', id)`, to an
  attendee row in this room with `actorType = guests` and exactly that actor id. On success `joinRoom` reuses that
  attendee as `previousParticipant`, so the display name and a lobby admission (`PERMISSIONS_LOBBY_IGNORE` on the
  attendee) survive; lobby rules themselves are unchanged. `TalkSession::getGuestActorIdsForRoomInAnyTab()` is
  new: the page request carries no tab id header, so `getGuestActorIdForRoom()` (key `<token>$<tabId>`) cannot see
  the value there; `joinRoom` tries its own tab's id and then any tab's, so a second tab of the same browser does
  not dead-end after the page gate let it through. A fresh browser has its own PHP session, so it has no actor id to
  present and is asked for the password. A removed guest (attendee deleted) is asked again.
- Files: `lib/Service/RoomFormatter.php`, `lib/Controller/RoomController.php`, `lib/Controller/PageController.php`,
  `lib/TalkSession.php`. Overlay: `lib/Commons/EventRooms.php` (parsing and decisions are pure static functions; only
  `setFor`/`payloadFor`/`guestReentry` use Nextcloud). PHP: yes. Overlaps: `RoomFormatter.php`, `RoomController.php`
  with 0016 and earlier. Endpoint: none. Tests: `tests/event-rooms-server.test.mjs` (+ `tests/php/event-rooms.php`,
  runs the real class; skips without php/docker unless `CI` or `COMMONS_REQUIRE_PHP`).
- Known limit: the bypass trusts a guest attendee that is still in the table. Guests removed from a room (kick, ban
  that removes the attendee, cleanup job) are asked for the password again; one who merely left keeps the right
  for as long as the PHP session and the attendee live.

### 0022-event-rooms-panel.patch
- What: the client half. A "Rooms" control (door icon + label, `NcActions` menu) in the top bar, shown to guests and
  logged-in users whenever the current conversation's `commonsEventRooms` is non-empty, in the conversation top bar and
  during a call (`TopBar.vue` is mounted in both). The menu lists "Main room" first, then the siblings by name; the
  current room is the selected, disabled entry; choosing another does `window.location.assign('/call/<token>')` (a
  full page load, so the password gate and guest session run). In a call a confirm dialog says "You will leave this
  call" first. Owners and moderators (participant types 1 and 2) also get "Call everyone back to the main room":
  after a confirm it posts "Everyone, please return to the main room now: <link>" into every sibling room with the
  existing chat message service (`postNewMessage`, no new endpoint); a failure shows an error toast naming that room
  and the loop continues. Mobile apps ignore the field: their users see separate rooms.
- Files: new `TopBar/EventRoomsMenu.vue`; overlay `src/utils/eventRooms.js` (pure helpers: `eventRoomEntries`,
  `eventRoomUrl`, `callBackTargets`, `mainRoomEntry`); `TopBar.vue`. PHP: no. Needs 0021 for the field. Overlaps:
  `TopBar.vue`. Endpoint: none. Tests: `tests/event-rooms-panel.test.mjs`.
- Verify by hand (none of this was run in a browser when the patch was written). Set the config for a main room with
  a password and lobby and two or three sibling public rooms; the three event admins must be moderators in all of
  them. (1) A guest opens the main link, enters the password, waits in the lobby, is admitted by a moderator; the
  "Rooms" control appears only now. (2) The guest picks "Room 2" (in a call: the confirm line appears first); it
  loads Room 2 with no password prompt only if Room 2 has none (siblings may have their own password: then it is
  asked). (3) The guest picks "Main room": no password prompt, still admitted (no second lobby wait), same display
  name. (4) A second, fresh browser (or a private window) opening the main link is asked for the password. (5)
  Delete the guest from the main room's participants, then reload: the password is asked again. (6) A user in the
  Nextcloud mobile app joining the same rooms sees separate rooms and no Rooms control. (7) A moderator picks "Call
  everyone back to the main room", confirms: the message with the main room link appears in every sibling room; with
  one sibling where the moderator is not a participant, an error toast names that room and the others still get it.
  (8) A logged-in non-moderator sees the Rooms menu but not the call-back entry. (9) Tab through the top bar: the
  menu opens with Enter or Space and its entries are reachable with the arrow keys.

### 0023-project-stage-call-state.patch
- What: the desktop project-room stage (the empty panel 0001 shows instead of the chat) said "No call in progress"
  whenever the viewer was not in the call, even while one was running and the top bar showed a green "Join call".
  It now reads the conversation's `hasCall`, the same field `CallButton.vue` uses, and says "A call is in progress /
  Join the call to meet" when a call is running. Reported 2026-11-30 during a live call test.
- Files: `src/views/MainView.vue` only. No PHP.

### 0024-pip-open-on-share-click.patch
- What: fixes 0020's automatic floating participants window, which in practice never opened. It was requested
  after the screen picker closed, by which point Chrome has normally spent the click's user activation, so
  `requestWindow()` was refused and the fallback was an in-tab button the sharer (now looking at the shared
  window) never sees. The window is now opened inside the share click itself, right after `getDisplayMedia()` has
  been called synchronously; cancelling the picker or a failed share closes it again. The old post-share open stays
  as a fallback (and still raises the in-tab prompt if refused). Reported 2026-11-30.
- Files: `TopBar/TopBarMediaControls.vue` only. No PHP.
- Verify by hand (Chrome or Edge, two or more others in the call): (1) Share screen: the floating window is up
  before or as the picker shows. (2) Cancel the picker: the window closes. (3) Share, then stop: the window closes.
  (4) The bottom-bar button still opens/closes it without sharing.

### 0025-recording-notice-based-bottom-bar.patch
- What: recording becomes notice-based, the way Zoom does it (decided 2026-11-30): no pre-join consent. The
  server gate added by 0015 (`RecordingController::start`) and the automatic start (`AutoRecordingListener`) no
  longer require the room's recording consent; they still require `proj-superadmin` (manual start), the group's
  `record` setting and audio. Every participant is told by 0019's "Recording is on/off" notice. ProjectHub keeps the
  room's consent flag at "not required" and lets the setting change during a call. The recording on/off button moves
  from the top bar into the in-call bottom bar, icon-only beside the other call buttons (secondary variant while
  recording or starting). Two moderators pressing Start together no longer roll the second one back to "off" with
  a failure toast: the server's `recording` error (already starting) now refetches the room state instead.
- Why: on 2026-11-30 every start in "Admin – Chat" was refused (403) because the room's consent flag was 0, while
  the button looked enabled; the spinner then fell back to "Start recording".
- Files: `RecordingController.php`, `Recording/AutoRecordingListener.php` (PHP); `TopBar/CallRecordingToggle.vue`,
  `TopBar/TopBar.vue`, `CallView/BottomBar.vue`, `store/conversationsStore.js`.
- Verify by hand: (1) a global admin in a group with recording on presses the bottom-bar record button: everyone
  sees "Recording is on", nobody was asked to consent on joining. (2) Press it again: "Recording is off". (3) Two
  admins press Start at once: one recording, no error toast. (4) "Automatically record" on: starting a call starts
  recording with the notice.

## overlay/

Whole files copied over the Talk tree by `build.sh` after the patches (testable without Talk):
`src/utils/calendarLinks.ts` (byte-identical to the portal's `src/utils/calendarLinks.ts`, enforced by a test),
`src/utils/pickMeetingCalendar.ts`, `src/utils/inviteTimezone.ts`, `src/components/MeetingScheduled.vue`,
`lib/Commons/MeetingRecurrence.php`, and for 0016/0017 `lib/Commons/ProjectTierPolicy.php`,
`lib/Commons/ProjectTierResolver.php`, `lib/Commons/ProjectRoomMapListener.php`, `src/utils/projectTierVisibility.js`, and for 0019 `src/utils/recordingNotice.js`, and for 0020 `src/utils/participantsPip.js`, and for 0021/0022 `lib/Commons/EventRooms.php` and `src/utils/eventRooms.js`. For 0075 `src/components/RightSidebar/CommonsAppSidebar.js` (and 0075 rewrites the 0071 overlay `src/components/ChatParticipantsDrawer.vue`), and for 0076 `src/utils/noiseGate.js` and `src/utils/media/pipeline/NoiseGate.js`. New `lib` files are listed in `dist/php-files.txt` and installed by
`deploy.sh --spreed-patch-only` even though they did not exist before.

### 0026-recording-default-on-admin-stop.patch
- What: recording is **on by default** in every group, project and event room (`RecordingService::commonsRecordingOn()`):
  a room records unless ProjectHub's `recording.room.<token>` explicitly says `"record": false`, which only global
  admins can set (ProjectHub 1.25.0). One-to-one, former one-to-one and note-to-self rooms never record.
  `AutoRecordingListener` and `RecordingController::start` both use it. `RecordingController::stop` now answers
  400 `admin_only` unless the caller is in `proj-superadmin`, so only global admins can switch a running
  recording off (it still ends with the call). Storage is unchanged: every recording goes to the 0015 archive.
- Files: `lib/Service/RecordingService.php`, `lib/Recording/AutoRecordingListener.php`,
  `lib/Controller/RecordingController.php`, `src/components/TopBar/RecordingButton.vue` (the "Automatically
  record" switch is locked on for chairs, with a note, using ProjectHub's `canTurnOff`). PHP: yes. Overlaps: the PHP
  files with 0015/0018/0025, `RecordingButton.vue` with 0013.
  Endpoint: reads ProjectHub app config `recording.room.<token>`. Tests: `tests/recording-default-on.test.mjs`.

### 0027-recording-video.patch
- What: recordings are **video** again (0015 made them audio-only while the recorder shared prod's 4 cores).
  `AutoRecordingListener` starts `Room::RECORDING_VIDEO`, `RecordingController::start` accepts only video
  (`admin_only_or_recording_disabled` otherwise), and the bottom-bar toggle and top-bar menu request video. The
  recorder runs on Whatbox next to the HPB (see `docs/infra/nextcloud-talk/`); storage is still the 0015 archive.
- Files: `lib/Recording/AutoRecordingListener.php`, `lib/Controller/RecordingController.php`,
  `src/components/TopBar/TopBarMenu.vue`, `src/components/TopBar/CallRecordingToggle.vue`. PHP: yes.
  Overlaps: 0015/0025/0026. Endpoint: none. Tests: `tests/recording-video.test.mjs`.

### 0028-simulcast-full-rate-tiles.patch
- What: no more pixelated 5-10 s when a tile becomes the main view. Upstream asks Janus for the low simulcast
  layer (~270p) for speaker-view thumbnails and switches to the top layer on promotion; Janus can only switch at
  the next keyframe, so the stretched low layer showed meanwhile. With up to `FULL_RATE_MAX_REMOTE` (8) other
  participants, every tile now receives the top layer (grid and speaker view), so promotion is a resize, not a
  switch. Above that, the old scheme applies but thumbnails get the medium layer instead of low. Changing the
  participant count re-evaluates every tile. Cost: each viewer downloads every remote camera at the top layer
  (up to the 4 Mbit/s `maxstreambitrate` each) while the call has 8 or fewer other participants.
- Files: `src/components/CallView/CallView.vue`. PHP: no. Overlaps: `CallView.vue` with 0024 (PiP).
  Endpoint: none. Tests: `tests/simulcast-full-rate.test.mjs`.

### 0029-archive-folder-creatable-check.patch
- What: fixes 0015's `RecordingService::getArchiveFolder()`, which called `$folder->isWritable()`. `OCP\Files\Folder`
  has no such method, so every recording start (automatic and manual) died with "Call to undefined method
  ...Folder::isWritable()" and the room got "The recording failed". Found by the Whatbox recorder E2E on
  2026-12-01; no recording had ever been made. Now checks `isCreatable()`, since recordings create new files.
- Files: `lib/Service/RecordingService.php`. PHP: yes. Overlaps: 0015/0018/0026. Endpoint: none.
  Tests: `tests/archive-creatable.test.mjs`.

### 0030-archive-refusal-reasons.patch
- What: `getArchiveFolder()`/`getArchiveOwner()` log a warning saying which check refused (owner unset, folder not
  found, or not a creatable folder, with its permissions) before throwing. Talk turns all of these into the same
  bare `owner_permission`, which hid the cause of the 2026-12-01 E2E failure.
- Files: `lib/Service/RecordingService.php`. PHP: yes. Overlaps: 0015/0029. Endpoint: none.
  Tests: `tests/archive-refusal-reasons.test.mjs`.

### 0031-adaptive-receive-quality.patch
- What: replaces 0028's fixed ceiling of 8 with a per-viewer governor (`src/utils/webrtc/ReceivedVideoQualityGovernor.js`).
  Every tile starts at the top simulcast layer, with no participant cap (calls over 12 start one step down), so a promoted
  tile never waits for a keyframe layer switch. Every 4 s the viewer's own `getStats()` across all receiving
  connections gives interval packet loss, dropped-frame ratio, decode ms per frame and median RTT. Two bad samples
  in a row (loss > 4%, dropped > 15%, decode > 28 ms or RTT > 700 ms) step down one level:
  1 = other tiles medium, 2 = other tiles low, 3 = main tile medium too. Eight clean samples (about 32 s) step back up.
  A step-up that fails within about 20 s doubles the next wait (up to 4 min), so it cannot flap. Save-Data starts at
  level 2. It affects only what this browser requests; nobody else in the call changes. Level changes are logged
  to the console as `[Commons] received video level a -> b`.
- Files: new `src/utils/webrtc/ReceivedVideoQualityGovernor.js`, `src/components/CallView/CallView.vue`. PHP: no.
  Overlaps: 0028 (supersedes its cap), 0024 (`CallView.vue`). Endpoint: none.
  Tests: `tests/adaptive-receive-quality.test.mjs` (runs the real decision logic extracted from the patch).

### 0032-call-view-stripe-and-share-errors.patch
- What: three call-view fixes reported 2026-12-01.
  - **Speaker view stuck as the default.** `startPresentation()` (any screen share) wrote "speaker view" into the
    room's saved view preference (`callprefs-<token>-isgrid`), so leaving a call while someone was sharing made the
    thumbnail stripe the default for every later call. A presentation's switch is now temporary (`persist: false`),
    `presentationStarted` is reset on join, and the preference moves to a new key `…-isgrid2`, because the old values
    no longer say what anyone chose. Everyone starts again from Talk's default (grid in group rooms).
  - **Grey name-only tile in the stripe.** In speaker view, the person in the main view also had a grey placeholder
    tile (outline avatar and name, speaking ring) in the stripe. `CallView` now passes that peer
    (`commonsMainPeerId`, mirroring the promoted view's `v-if` chain; null for a screen or the local camera) and
    `VideosGrid` leaves them out of the stripe. "Fewer than two videos" still counts everyone.
  - **Screen share errors.** A failure other than a cancelled picker now names the cause (`NotReadableError` /
    `NotFoundError` / `AbortError`: OS screen-recording permission or, on Linux, the PipeWire portal;
    `InvalidStateError`: the tab lost focus; `NotSupportedError`), the generic message appends the error name, and
    every failure is logged as `[Commons] screen share failed:` in the console.
- Files: `stores/callView.ts`, `CallView/CallView.vue`, `CallView/Grid/VideosGrid.vue`,
  `TopBar/TopBarMediaControls.vue`. PHP: no. Overlaps: `CallView.vue` with 0020/0031, `TopBarMediaControls.vue`
  with 0024. Tests: `tests/call-view-stripe-and-share-errors.test.mjs`.
- Verify by hand: (1) three people in grid view; one shares and stops; leave and rejoin: still grid. (2) Speaker view:
  the main person has no grey tile in the stripe; when the speaker changes, the stripe swaps them. (3) Firefox share
  with screen recording denied by the OS: the toast names the permission.

### 0033-recording-manual-only.patch
- What: no automatic recording (decided 2026-12-01). `AutoRecordingListener` returns before starting anything, so a
  recording exists only when someone presses the in-call record button (0025's `CallRecordingToggle`), and that
  button always shows the state someone actually started. ProjectHub's per-group `record` setting (still on by
  default, 0026) now only allows the button; the Recording pane relabels "Automatically record" to "Allow recording"
  and says calls are not recorded automatically. Also fixes the archive filename: the group-name sanitising regex
  ended at an escaped `/` (`preg_replace(): Unknown modifier ']'`, RecordingService.php), returned null, and every
  file was named "Talk room - …". It now uses a `#` delimiter.
- Files: `lib/Recording/AutoRecordingListener.php`, `lib/Service/RecordingService.php`,
  `TopBar/RecordingButton.vue`. PHP: yes. Overlaps: 0015/0025/0026/0027. Tests: `tests/recording-manual-only.test.mjs`.
- Verify by hand: start a call in a group room: no "Recording is on" notice. Press record: notice, and the file in
  `Admin/Meeting Recordings` is named after the group.

### 0034-pip-in-click-chromium-only.patch
- What: 0024's in-click opening of the floating participants window is limited to Chromium browsers
  (`navigator.userAgentData.brands` includes Chromium). Firefox 151 also implements Document Picture-in-Picture, so
  0024 opened the window there too, and on macOS Firefox the share then failed with the generic error after a
  screen was picked (Karina, 2026-12-01). In other browsers the window opens from the share's success callback, or
  0020's in-tab prompt appears if the browser refuses.
- Files: `TopBar/TopBarMediaControls.vue`. PHP: no. Overlaps: 0024, 0032. Tests: `tests/pip-in-click-chromium-only.test.mjs`.

### 0035-no-one-hour-call-notice.patch
- What: the call timer no longer pops up "The call has been running for one hour." Calls have no length limit here
  (`max_call_duration` is unset, so Talk's MaximumCallDuration job does nothing), and on 2026-12-01 the notice
  appeared at the same moment a signaling stall dropped everyone, so it read as the cause.
- Files: `TopBar/CallTime.vue`. PHP: no. Overlaps: none. Tests: `tests/no-one-hour-call-notice.test.mjs`.

### 0036-public-link-is-group-chat.patch
- What: 0004's "Public link" dialog now describes ProjectHub 1.28.0's behaviour: the link is the group's own chat
  with a password (no separate "<Group> – Public" room, no lobby), so guests are in the same calls as the members
  and can read the chat history. The "Open public conversation" button is gone (it is this conversation). On
  2026-12-01 a member opened Admin's public link and landed in a separate call nobody else was in.
- Files: `TopBar/PublicLinkButton.vue`. PHP: no. Overlaps: 0004. Tests: `tests/public-link-is-group-chat.test.mjs`.

### 0037-waiting-room.patch
- What: a Zoom-style Waiting Room for a group's public link (ProjectHub 1.29.0 turns Talk's lobby on with the
  password). A guest enters the password, then their name (the name prompt now comes before the Waiting Room
  or a call, from `MainView`), then sees "You are in the Waiting Room". When a moderator clicks the new labelled
  **Admit** button next to them in Participants (or turns the Waiting Room off), they see "You have been
  admitted" and the call opens with camera and microphone on, as soon as a call is running. If the call needs
  recording consent, the device check opens instead. Guests without a name are not listed for moderators.
  Every signed-in participant skips the Waiting Room (`Participant::commonsWaitingRoom()` adds
  `PERMISSIONS_LOBBY_IGNORE` for `users` actors), so turning it on in a group chat never holds back members;
  only guests wait. User-facing "lobby" strings read "Waiting Room" (English source strings, so other
  locales fall back to English for these). From the 2026-12-01 request after a guest landed unnamed in a lobby.
- Files: `views/MainView.vue`, new `WaitingRoomNotices.vue`, `ChatView.vue`, `composables/useJoinCall.ts`,
  `Participants/ParticipantItem.vue`, `Participants/ParticipantsTab.vue`, `LobbyScreen.vue`, `LobbyStatus.vue`,
  `LobbySettings.vue`, `PermissionsEditor.vue`, `NewConversationSetupPage.vue`, `CallFailedDialog.vue`,
  `TopBar/PublicLinkButton.vue`. PHP: yes (`Participant.php`, `GuestManager.php`, `RoomPresets/Webinar.php`).
  Overlaps: 0036, the tier policy in `Participant.php`. Tests: `tests/waiting-room.test.mjs`.

### 0038-hide-departed-guests.patch
- What: the Participants list shows a guest only while they are connected (a session) or in the call, as in
  Zoom. Talk keeps a guest's attendee after they leave so their chat messages keep a name, and every visit
  through a public link is a new guest, so a guest who tested the link four times showed up four times,
  offline, on 2026-12-01. Nothing is deleted; the entries are only hidden.
- Files: `Participants/ParticipantsTab.vue`. PHP: no. Overlaps: 0037. Tests: `tests/hide-departed-guests.test.mjs`.

### 0039-release-media-on-pagehide.patch
- What: stops every camera and microphone track (`MediaDevicesManager._tracks`) on `pagehide`. Reloading a
  Talk page in a call with camera and mic on froze Vivaldi 8.3 on Linux every time (2026-12-01). A stack
  capture showed the browser process idle and the tab's renderer main thread in an untimed wait inside its
  own teardown. `pagehide` (not `beforeunload`) so a cancelled "leave this page?" prompt keeps the camera on.
- Files: `utils/webrtc/MediaDevicesManager.js`. PHP: no. Overlaps: none.
  Tests: `tests/release-media-on-pagehide.test.mjs`.

### 0040-no-leave-site-prompt.patch
- What: Talk no longer asks "Leave site?" (`beforeunload` + `preventDefault`) when a page in a call, or with
  a message still sending, is reloaded or closed. On reload, Chromium blocks the page's main thread until the
  prompt is answered; Vivaldi 8.3 on Linux never showed it, so the tab and then the whole browser froze until
  it was killed (2026-12-01, reproduced every time; stack captures showed the renderer's main thread in an
  untimed wait and the camera still open, i.e. before `pagehide`). Applies to the main app, the Files
  sidebar call, the floating call overlay and the public-share sidebar. Zoom's web client does not prompt either.
- Files: `App.vue`, `views/FilesSidebarCallView.vue`, `FloatingCallOverlay.vue`, `FilesSidebarTabApp.vue`,
  `PublicShareSidebar.vue`. PHP: no. Overlaps: none. Tests: `tests/no-leave-site-prompt.test.mjs`.
- Verify by hand: macOS Firefox, share a window: sharing starts; the floating window opens after it or the prompt
  shows. Chrome: unchanged from 0024.

### 0041-live-captions-own-and-quiet.patch
- What: two fixes for live captions (`docs/infra/live-whisper/README.md`). (1) A speaker now sees their own
  captions. The transcription service sends each caption to every viewer, the speaker included, tagged with the
  speaker's session id, but only remote `CallParticipantModel`s listened, so the speaker's own copy was dropped.
  `LocalCallParticipantModel` now re-emits captions for its own session, and the renderer shows them under the
  speaker's own name and avatar. (2) No join or leave chime for internal clients. The transcription service joins
  the call as an internal signaling client whenever captions are turned on or off (and after any restart), and
  every participant heard the chime (reported by Winnie, 2026-12-01).
- Files: `utils/webrtc/models/LocalCallParticipantModel.js`, `components/CallView/shared/LiveTranscriptionRenderer.vue`,
  `utils/webrtc/webrtc.js`. PHP: no. Overlaps: none. Tests: `tests/live-captions-own-and-quiet.test.mjs`.

### 0042-chairs-record.patch

Working-group chairs can start and stop recordings in their group's call, as global admins can (2026-12-02).
`RecordingController::start`/`stop` used to require `proj-superadmin` and, through
`#[RequireLoggedInModeratorParticipant]`, room moderator, which chairs are not (patch 0016). Both now use
`#[RequireLoggedInParticipant]` plus `ProjectTierResolver::mayRecord()` (overlay): Nextcloud admin or
`proj-superadmin` anywhere, otherwise an effective chair (`chair-<slug>` and `tier-active-<slug>`) of one of
the room's project groups, independent of `tier_enforcement`, failing closed. The in-call button
(`CallRecordingToggle.vue`, 0019) now shows whenever ProjectHub's `/api/recording` says `canManage`, which is
exactly admins and chairs; it no longer also needs moderator. The room must still allow recording (0026), and
the recording is still video (0027). A chair's recording lands in `Admin/Meeting Recordings`; the "stored"
notification goes to the global admins, because chairs cannot open the archive (0015).

### 0043-global-admin-group.patch

The global-admin group is `proj-admin` since 2026-12-02 (also the Admin project's own group, and user_ldap's
`ldapAdminGroup`); it replaces `proj-superadmin`, which the sections above name. Until `proj-superadmin` is
retired both count. Overlay: `ProjectTierPolicy::ADMIN_GROUPS` is `admin`, `proj-admin`, `proj-superadmin`;
`buildRoomMap` drops the `admin` slug from any room that has another project group (proj-admin is attached to
every project room, and names a room's project only in the Admin room); `ProjectTierResolver::isGlobalAdmin()`
checks the two lldap groups and fails closed. The patch points the two remaining direct group checks at it:
`RecordingController::shareToChat` (0018) and `RecordingService::archiveNotificationRecipients` (0018), which
now announces chair-started recordings to `proj-admin` members.
- PHP: yes. Overlaps: 0018 (both hunks). Endpoint: none. Tests: `tests/global-admin-group.test.mjs`,
  `tests/php/project-tier-policy.php`.

### 0044-guest-grid-follows-speaker.patch
- What: guests (non-moderator attendees, such as people who joined through a public link) now get the same
  tile order in the call grid as members: screen shares first, then whoever is speaking (temporarily
  promoted), then cameras on, then audio-only, then everyone else. Upstream skipped this ordering for guests
  because their participants store may not be initialised, so a guest saw tiles in join order and an active
  speaker on page 3 stayed on page 3. The store is read only for the audio-only group, which is already
  guarded by `participantsInitialised`; until it is initialised, audio-only participants simply sort last.
  The unused `isGuestNonModerator` computed is removed. Requested 2026-12-03 for the End-of-Year Showcase,
  where most of the audience are guests.
- Files: `CallView/Grid/VideosGrid.vue`. PHP: no. Overlaps: `VideosGrid.vue` with 0020 and 0032.
  Tests: `tests/guest-grid-follows-speaker.test.mjs`.
- Verify by hand: in a call with more tiles than fit on one page, join as a guest through the public link and
  have a member on a later page speak: their tile moves to the first page. Start a screen share: it comes first.

### 0045-adaptive-quality-hardening.patch
- What: hardens 0031's receive governor after the 2026-12-01 E2E.
  - **Survives CallView remounts.** 0031 kept the governor's state in the component and restarted at
    `initialLevel()` on every mount, with `callParticipantModels.length` usually 0 at that moment, so any remount
    (an `isInCall` flip during a signaling reconnect, MainView ↔ floating call overlay) jumped straight back to
    level 0 and forgot the step-up backoff. That is why recovery looked like 15-25 s instead of ≥32 s per level.
    The state now lives in a module-level registry keyed by the room token: a remount within 10 minutes resumes
    the level and the backoff (its first stats interval is ignored, as it has no baseline), and a CallView that
    mounts before the old one unmounts takes the session over instead of running a second loop.
  - **Reads the real stutter and saturation signals.** Besides loss, dropped frames, decode time and RTT, a
    sample now counts the share of stream time frozen (`totalFreezesDuration`, bad > 8%), jitter-buffer delay per
    emitted frame in the interval (bad > 500 ms), frames received but never decoded or dropped (bad > 25%), and
    local CPU saturation: the share of the interval our own camera encoder was CPU-limited
    (`qualityLimitationDurations.cpu`, else `qualityLimitationReason === 'cpu'`; bad > 50%). The publishing
    connection is sampled for this (HPB). A metric the browser does not report is neutral.
  - **Readout for testing.** `window.__commonsVideoLevel` holds `{ key, level, resumed, reason, verdict, sample,
    ticks, skippedHidden, at }`, updated every 4 s, and the start level is logged (`[Commons] received video
    level N (start|resumed)`). `skippedHidden` counts ticks skipped because the tab was hidden: a browser on an
    invisible workspace may never sample, which is the likely reason the 0031 log line was never seen in an E2E.
  - The layer mapping moves into the governor (`spatialFor`), unchanged. It sets camera layers only, through
    `setSimulcastVideoQuality` → `Peer.selectSimulcastStream` (`selectStream` to the HPB/Janus); screen shares
    (`screenPeer`) are never stepped down. Without the HPB (`simulcast` feature absent) the requests are no-ops.
- Files: `src/utils/webrtc/ReceivedVideoQualityGovernor.js`, `src/components/CallView/CallView.vue`. PHP: no.
  Overlaps: 0031 (same files), `CallView.vue` with 0024/0032. Endpoint: none.
  Tests: `tests/adaptive-quality-hardening.test.mjs` (applies 0045 to 0031's governor with `git apply` and runs it).
- Verify by hand: in a call, `window.__commonsVideoLevel` ticks every 4 s. Throttle the network in DevTools
  (e.g. 1 Mbit/s): within about 8 s the level steps down and the console logs it. Open another conversation
  (floating overlay) and come back: the console says `(resumed)` with the same level.

### 0046-screening-profile.patch
- What: a "screening performance profile" for chosen rooms, so a film can be shown by screen sharing it with its
  sound. Unlike the project-room patches it applies to **any** conversation whose token is in the config. It changes
  only browser-side media settings; the HPB caps stay as configured.
  - **Sharer.** `getDisplayMedia` asks for 1920x1080 at 30 fps (`ideal`/`max` only: `min`/`exact` throw) and stereo
    audio with echo cancellation, noise suppression and gain control off (upstream already turns those off), and
    offers system audio, tab switching, and excludes the Talk tab itself. The video track is hinted `motion` (keep the
    frame rate, give up resolution first) and the audio `music`. Once the HPB answers, the screen publisher's video
    sender gets `maxBitrate` = the screen cap the signaling server advertises in its room join response
    (`room.bandwidth.maxscreenbitrate`, 6291456 today; 6 Mbit/s if absent; clamped to 1.5-12 Mbit/s), `maxFramerate`
    30, `priority`/`networkPriority` high and `degradationPreference: 'maintain-framerate'` (separately, so a refusal
    keeps the rest). Without it Chrome caps a single 1080p stream at about 2.5 Mbit/s, whatever Janus allows. The
    publisher's offer says `stereo=1;sprop-stereo=1` for Opus, so Janus marks the stream stereo (`opusstereo`) and
    offers it to viewers as stereo; the SFU's answer gets `stereo=1;sprop-stereo=1;maxaveragebitrate=128000`
    before it is applied, so Chrome sends stereo at 128 kbit/s instead of mono at about 32 kbit/s.
  - **Viewers.** A screen's subscriber answer says `stereo=1`, so the film is played in stereo, not downmixed.
  - **Cameras yield** while any screen share runs in the room: every received camera is requested at the low
    simulcast layer and the middle temporal layer (over 0031/0045's choice, which still runs and resumes the moment
    the share stops), and every sent camera is capped at `QUALITY.LOW` (about 560x420), even while speaking. The
    screen itself is not simulcast (upstream never munges simulcast into a `screen` offer), so it has a single top
    layer and 0045's governor never sees it.
  - **Sharer warnings** (screening rooms only): a share without sound ("play it in a Chrome or Edge tab, share that tab
    and keep 'Also share tab audio' on"), and a share with sound while the microphone is on (mute or use headphones,
    or the audience hears the film twice).
  - Console: `[Commons] screening: screen sender set to N bit/s (video, audio)` on the sharer,
    `[Commons] screening: cameras yield to the screen share` / `back to normal` on everyone.
- Config: app config `spreed` key `commons_screening_rooms`, a JSON list of room tokens. Missing, invalid, or not a list:
  off everywhere. Entries that are not tokens are dropped (`ScreeningRooms::parse`). Payload: `RoomFormatter` adds
  `commonsScreening` (`false` by default; set after the lobby return, next to `commonsEventRooms`). The client reads it at
  call join (`webrtc/index.js`) and keeps it current from `CallView`.
- Files: `lib/Service/RoomFormatter.php`, `CallView/CallView.vue`, `utils/signaling.js`,
  `utils/webrtc/SentVideoQualityThrottler.js`, `utils/webrtc/index.js`, `simplewebrtc/getscreenmedia.js`,
  `simplewebrtc/peer.js`. Overlay: `src/utils/screeningProfile.js` (all the logic, no imports),
  `lib/Commons/ScreeningRooms.php`. PHP: yes. Overlaps: `RoomFormatter.php` with 0016/0021, `CallView.vue` with
  0020/0024/0031/0032/0045, `getscreenmedia.js` with 0020. Endpoint: none.
  Tests: `tests/screening-profile.test.mjs` (+ `tests/php/screening-rooms.php`).
- Merge order (talk-window-1203): 0046 sits directly after 0045 and before 0047, so 0047 is the patch that was
  regenerated. 0046 was generated against 0001-0045 and needed no changes. Its Firefox-safety rules: `contentHint` is
  set only when `'contentHint' in track`; `degradationPreference` is set only when the sender's `getParameters()`
  already reports the field (Chromium), so Firefox never receives it. Firefox's `networkPriority` is still written
  inside the try/catch; it is ignored by Firefox, not rejected. Not verified in a real Firefox call.
- Not covered: the Talk desktop app (Electron) path of `getscreenmedia.js` keeps upstream constraints; Firefox and
  Safari share no tab audio, and Firefox ignores `contentHint`/`networkPriority`. Live captions only transcribe
  microphones (`live_transcription` requests `roomType: video`), so the film's dialogue is not captioned; the Q&A is.

#### Runbook: a screening

Turn on, per room, as the `nextcloud` user (`sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ ...`):

    occ config:app:set spreed commons_screening_rooms --value='["bvgchhmf","79xre285"]'   # All Members, Speaker Series WG
    occ config:app:get spreed commons_screening_rooms
    occ config:app:delete spreed commons_screening_rooms                                    # off everywhere

The value is the whole list: to add or remove one room, set the full list again. Participants pick it up on their
next call join or room refresh (a page reload is enough). Check: the room API
(`/ocs/v2.php/apps/spreed/api/v4/room/<token>`, as a member) returns `commonsScreening: true`, and in a call the
console logs `[Commons] screening: cameras yield to the screen share` when a share starts.

Pre-flight for the filmmaker (do a full test run in the same room, days before):
1. Chrome or Edge on a laptop or desktop, current version, on a **wired** connection (or strong Wi-Fi close to the
   router), other uploads and cloud sync paused, laptop on mains power.
2. Open the film file in its own Chrome tab (drag the .mp4 into a new tab) or a streaming page in a tab. Not a
   separate player app: Chrome only shares a window's sound on Windows/ChromeOS when sharing the entire screen.
3. In Talk, Share screen → **Chrome tab** → pick the film tab → keep **"Also share tab audio"** on → Share. If Talk
   warns that the share has no sound, stop and share the tab again with that switch on.
4. **Mute the microphone** during the film (or wear headphones), unmute for the Q&A. Talk warns when it is on.
5. Play full screen in the shared tab (F11 or the player's full-screen button); do not switch the shared tab away.
6. Ask one viewer to confirm picture and sound in the first minute. Cameras go small while the film runs; that is
   intended.
7. Console check (F12) on the sharer: `screen sender set to 6291456 bit/s (video, audio)`.

### 0047-firefox-parity.patch
- What: makes Firefox senders cheaper and visible, and tells Firefox users when video is likely to freeze.
  Chromium and WebKit are unchanged: they still get `pc.addTrack(track, stream)`, and the governor reads the same
  fields for them. Firefox has no `qualityLimitationReason`, and its three software VP8 layers make a CPU-starved
  sender freeze without any signal we read. Four parts:
  - **Send profile (`src/utils/webrtc/firefoxSendProfile.js`).** Firefox camera simulcast is created with
    `addTransceiver(track, {sendEncodings})` (rids `h`/`m`/`l`) instead of `setParameters` that changes the encoding
    count. That only works through Firefox's old-setParameters shim, which Nightly has switched off. The top layer is
    capped: **desktop 540p at 24 fps, Android 360p at 15 fps**, and the other two layers follow it (ladder 540/270/135
    and 360/180/90). A camera already below the cap is not upscaled. Afterwards `setParameters` only sets `maxBitrate`
    on the existing encodings, with a `.catch`. If the count is not 3, the browser logs
    `[Commons] simulcast unavailable` instead of silently sending one layer.
  - **Why three rids and a cap, not two rids.** Dropping `m` saves about 19% of source encode work at 720p, and it
    removes the step the governor takes for every Firefox viewer (`spatialFor` level 1, and main-tile level 3). A
    two-rid ladder would also need a Janus-side selection change. The cap saves about 33% at 720p and keeps the layers
    viewers already select. Android also drops the frame rate, which is where a phone's CPU budget goes. The cost:
    Firefox senders show at 540p (360p on Android) to Chromium viewers. Not measured yet.
  - **Governor CPU proxy (`ReceivedVideoQualityGovernor.js`).** When an outbound stream has neither
    `qualityLimitationDurations` nor `qualityLimitationReason` (Firefox), the CPU share is the encoder's busy fraction:
    the sum over that connection's layers of `totalEncodeTime` delta over wall time. A `framesPerSecond` shortfall
    against the target counts only while the encoder is busy above 0.3, so a dark camera does not look like
    saturation. Gecko also gets stricter thresholds (`GECKO_BAD`: freeze 5% and jitter 400 ms, instead of 8% and
    500 ms), not tuned from field data. `window.__commonsVideoLevel.missing` (and `sample.missing`) lists the outbound and
    inbound fields the browser did not report, so a blind session is visible.
  - **Screen share.** Share Screen no longer counts as supported through a Firefox user-agent match. Firefox for Android
    has no `getDisplayMedia`, so the button stays hidden there. Desktop Firefox has had `getDisplayMedia` since 66, so
    it is unaffected. Feature detection for `contentHint` and `degradationPreference` lives in 0046's
    `screeningProfile.js` (`'contentHint' in track`; `degradationPreference` only when `getParameters()` reports it),
    so neither is written on Firefox.
  - **In-call notice.** On Firefox only, once per browser (localStorage `commons.firefoxNotice.shown`), a dismissible toast
    for 15 s: "Video works best in Chrome, Edge or Safari. Switch browser if video freezes." It never blocks the call.
    Switched off with spreed app config `commons_firefox_notice` (default on; PageController serves it as initial state):
    `occ config:app:set spreed commons_firefox_notice --value 0`, no deploy needed.
- Files: new `src/utils/webrtc/firefoxSendProfile.js` and `src/utils/firefoxNotice.js`;
  `src/utils/webrtc/simplewebrtc/peer.js` (constructor and `_replaceTrack` use `_addSentTrack`; the Firefox block in
  `offer`); `src/utils/webrtc/ReceivedVideoQualityGovernor.js`; `src/utils/webrtc/simplewebrtc/simplewebrtc.js`;
  `src/utils/browserCheck.ts` (`isAndroid`); `src/components/CallView/CallView.vue` (governor options, notice);
  `lib/Controller/PageController.php` (one initial-state line). PHP: yes. Endpoint: none.
- Overlaps with **0046** (merged on `talk-window-1203`, 0046 first): `peer.js` (imports; the 0046 hunk in `offer()`
  sits right after the Firefox block this patch rewrites), `CallView.vue` (both add to the import from
  `@nextcloud/dialogs`, which 0047 extends with `showInfo`; `mounted()` and `startGovernor` options are 0047's), and `getscreenmedia.js` (0046 only). **Merge-order decision:** 0047 is regenerated against a
  tree with 0001-0046 applied, and 0046 is not changed. Conflict resolutions in the regenerated patch: `peer.js`
  import line now reads `import { isAndroid, isSafari }` plus the `firefoxSendProfile.js` import, with 0046's
  `screeningProfile.js` import kept as the last line; `CallView.vue` keeps the existing
  `showMessage, showWarning` import and adds `showInfo`. The `offer()` Firefox block (0047) and the 0046 Opus munging after the offer both survive.
  0046 does not touch `ReceivedVideoQualityGovernor.js`, `firefoxSendProfile.js` or `simplewebrtc.js`. Overlap with
  0031/0045: `aggregateSample` and `acquireController` take a new optional trailing argument.
- Tests: `tests/firefox-parity.test.mjs` (19 tests; `node --test tests/firefox-parity.test.mjs`). It rebuilds the
  governor as 0031, then 0045, then 0047, with `git apply`. Its Chromium test runs the 0045 and 0047 governors on the
  same Chromium-style stats and requires the same sample.
- Manual real-call test plan (**not yet done: nothing in this patch has been tested in a real call**):
  1. Firefox (desktop, Windows) sender, Chrome receiver. In `about:webrtc`, the outbound video should show three rids
     (`h`, `m`, `l`) and the software VP8 encoder, with frame rate near 24 fps and the top layer at 540p. In the
     console, `window.__commonsVideoLevel.missing` should list `outbound-rtp.qualityLimitationDurations`, and nothing
     about `totalEncodeTime` or `framesEncoded`.
  2. Firefox (Android) receiver, 4-tile call. The notice appears once and stays gone after a reload. Check
     `window.__commonsVideoLevel.sample` for `freeze` and `jitterMs`. Share Screen must be hidden.
  3. Firefox (Android) sender: `about:webrtc` should show 360p at 15 fps and three rids. Throttle the CPU (DevTools CPU
     x4 on desktop, or a low-end phone) and watch whether `cpu` rises above 0.5 and the receive level steps down.
  4. Chrome control, same call and viewer: the Chromium outbound stats still include `qualityLimitationDurations`, no
     notice appears, and layers are 720p/360p/180p as before.
  5. `commons_firefox_notice` = 0: reload Firefox and confirm no notice.

### 0048-participants-drop-off-when-they-leave.patch
- What: the Participants list stops showing people once they leave, and catches up within seconds.
  - **Public rooms only (type 3).** A logged-in member who is neither connected (no session) nor in the call is
    hidden, as 0038 hides guests. Group, private and one-to-one rooms keep the full member list, because there
    the list is the membership roster. The viewer is never hidden (by user id or own session). Moderators and
    owners are not exempt. Pending invitees (`emails`) and federated/group actors are not touched.
    Helper: `overlay/src/utils/departedParticipants.js` (`isDepartedPublicMember`).
  - **3 s refetch on users-left.** `useGetParticipants.ts` `handleUsersLeft` calls `throttleFastUpdate()` (3 s)
    instead of `throttleLongUpdate()` (60 s). `sessionStore.updateSessionsLeft` already runs first and commits the
    departed session out of the participant's `sessionIds` synchronously, so the filter sees the left-state
    without waiting for the refetch.
  - **Not changed:** a participant whose browser vanished without leaving (no `signaling-users-left`) stays
    listed until Talk's server-side session timeout removes the session (about 100 s).
- Files: `src/components/RightSidebar/Participants/ParticipantsTab.vue`, `src/composables/useGetParticipants.ts`,
  `overlay/src/utils/departedParticipants.js` (new). PHP: no. Overlaps: 0038 (same filter), 0037, 0017.
  Tests: `tests/departed-participants.test.mjs`.

### 0049-browser-check-by-engine.patch
- What: stop the permanent "The browser you're using is not fully supported" error in modern browsers whose name
  is not on upstream's list. Upstream decides support by brand (`Firefox`, `Chrome`, `Opera`, `Safari`, `Edge`,
  `Brave`, `Yandex`), so Ecosia and other iOS browsers, Samsung Internet, Vivaldi, Arc, DuckDuckGo and in-app
  browsers all got the error although calls work in them. Now a browser also counts as supported when its engine
  is Blink, WebKit or Gecko **and** it has `RTCPeerConnection` and `getUserMedia`, unless `blockCalls` already
  applies. Hit during the 2026-12-03 showcase: an Ecosia iPhone attendee and a Samsung Internet attendee.
- Not changed: `blockCalls` (genuinely old versions are still blocked), and the per-browser flags (`isSafari`,
  `isChrome`…) that other code branches on.
- Files: `src/utils/browserCheck.ts`. PHP: no. Overlaps: 0047 (same file, `isAndroid`; 0049 applies after it).
  Tests: `tests/browser-check-by-engine.test.mjs`.

### 0050-public-link-copy-only.patch
- What: the "Public link" dialog shows only the group chat's link and a copy button. No password, no Waiting Room,
  no explainer text, no "New password" or "Open public conversation" buttons. Needs ProjectHub 1.37.0, whose
  `GET /api/public-room` always returns the chat's link to global admins and which no longer sets a password or lobby.
  Chats that got a password or lobby under 1.29.0-1.36.0 keep them until cleared in the conversation's settings.
- Files: `src/components/TopBar/PublicLinkButton.vue`. PHP: no. Overlaps: 0004, 0036, 0037 (same file; 0050 applies after).
  Tests: `projecthub/tests/public-room.test.mjs`.

### 0051-meeting-attendees-inline.patch
- What: the Set Up a Meeting dialog shows the attendee picker inline (search box, selected bubbles, the checklist of
  everyone in the conversation, all checked by default) under "Invite all users and emails in this conversation".
  The "Add attendees" button and its separate dialog are gone. Unticking anyone clears "invite all", as before.
  One-to-one conversations keep only the single "Invite {user}" switch.
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0002, 0008, 0009, 0037 (same file; 0051 applies after).

### 0052-meeting-date-time-labels.patch
- What: Set Up a Meeting's date and time rows. The single-day date picker no longer repeats "Date" under the bold
  Date heading (its label is visually hidden; Multi-Day still shows Start date / End date). The "Time" heading and
  the "to" between the pickers are gone; Start Time and End Time each have their own bold label above the picker.
  The Meeting scheduled confirmation's heading reads "Add to My Calendar", matching ProjectHub's Calendar tab.
- Files: `src/components/CalendarEventsDialog.vue`; the heading is in `overlay/src/components/MeetingScheduled.vue`. PHP: no.
  Overlaps: 0006, 0009, 0012, 0051 (same files; 0052 applies after).

### 0053-chips-off-search-tab-public-link.patch
- What: Set Up a Meeting has no attendee chips; the list alone shows who is selected (highlighted row with a check),
  matching ProjectHub's Calendar tab. Message search moves from the magnifier beside the conversation name to a
  "Search chat" tab after Shared items, and the sidebar tabs share its width so all fit. The Public Link button moves
  from the trailing Settings group to sit beside Set Up a Meeting and Start Call, as a labelled primary (purple, white
  text) button; "Start call" reads "Start Call".
- Files: `src/components/CalendarEventsDialog.vue`, `src/components/RightSidebar/RightSidebar.vue`,
  `src/components/RightSidebar/RightSidebarContent.vue`, `src/components/TopBar/TopBar.vue`,
  `src/components/TopBar/PublicLinkButton.vue`, `src/components/TopBar/CallButton.vue`. PHP: no.
  Overlaps: 0004, 0050, 0051 (same files; 0053 applies after).

### 0054-waiting-room-in-settings-top-bar-order.patch
- What: The sidebar no longer shows the "Turn off Waiting Room" / "Import email participants" strip when the Waiting
  Room is on; the Waiting Room is switched on and off only in Settings → Meeting. "Import email participants" (CSV)
  is removed from Settings too. In a project room the Recording button joins Public Link beside Set Up a Meeting and
  Start Call; Fullscreen (now labelled "Fullscreen" / "Exit Fullscreen") and Settings sit flush at the trailing edge.
- Files: `src/components/RightSidebar/RightSidebar.vue`, `src/components/ConversationSettings/LobbySettings.vue`,
  `src/components/TopBar/TopBar.vue`. PHP: no. Overlaps: 0053 (TopBar.vue; 0054 applies after).

### 0055-meeting-button-primary-trailing-group-flush.patch
- What: The Set Up a Meeting / upcoming Meeting button is primary (purple, white text) like Start Call and Public
  Link. Recording returns to the trailing group, and Recording, Fullscreen and Settings sit flush at the trailing
  edge (the bar's padding already clears the sidebar toggle, so the extra margin is gone).
- Files: `src/components/CalendarEventsDialog.vue`, `src/components/TopBar/TopBar.vue`. PHP: no.
  Overlaps: 0053, 0054 (same files; 0055 applies after).

### 0056-end-time-trailing-edge.patch
- What: Set Up a Meeting's time row puts Start Time at the leading edge and End Time at the trailing edge of the
  dialog, each picker at its natural width, with the End Time label right-aligned. ProjectHub's Calendar dialog
  (`src/schedule/EventDialog.vue`) mirrors it.
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0051, 0052 (same file; 0056 applies after).

### 0057-meeting-invite-dropdown-add-to-my-calendar.patch
- What: Set Up a Meeting replaces "Invite all users and emails" with an Invite dropdown: All Active Members (the
  group's chairs and active members, from ProjectHub `talk-calendars` -> `active`; "Everyone in this conversation"
  outside a project room), No one, or Only the People I Select Below (the search and list appear only for this one,
  starting empty). One-to-one rooms keep upstream's checkbox. A new "Add to my Calendar" checkbox (on by default)
  saves a second copy to the organiser's own calendar with no attendees, so nobody is invited twice; it is skipped
  when the meeting already went to that calendar. The Start/End Time pickers get a fixed 9.5em width (at `auto`,
  from 0056, they collapsed to show only "0").
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no (ProjectHub's ContextService supplies `active`).
  Overlaps: 0008, 0051, 0053, 0056 (same file; 0057 applies after).

### 0058-meeting-recipients-sections-public-link-password.patch
- What: Set Up a Meeting. The summary under the invitees reads "People Receiving Notifications: X, Y, Z" (every
  name; "No one" otherwise), centred. "Attendees" becomes the section header "Attendees to Invite" and the dropdown's
  own "Invite" label is gone (the header labels it). Section headers keep the form's label spacing plus one extra gap
  above. "Add To My Calendar" is a section of its own: a bold checkbox flush with the left edge and the helper text
  "Opens your personal calendar to add event" under it. Public Link dialog: a "Use Password" checkbox; ticking it
  generates a new password (shown once, with a copy button), unticking it removes the password, and "New password"
  replaces it (ProjectHub 1.41.0 `POST /apps/projecthub/api/public-room/password`, global admins only; no Waiting Room).
  Also the real fix for Start/End Time showing only "0": 0057's 9.5em rule tied on specificity with the later
  generic `.calendar-meeting .native-datetime-picker { width: calc(50% - …) }` and lost; a doubled class wins now.
- Files: `src/components/CalendarEventsDialog.vue`, `src/components/TopBar/PublicLinkButton.vue`. PHP: no.
  Overlaps: 0004, 0050, 0053, 0057 (same files; 0058 applies after).

### 0059-participants-count-in-call-hide-admin-groups.patch
- What: the sidebar's "Participants (N)" counts the people in the call right now (no number when nobody is). It used
  to count every attendee Talk returns, including rows the list hides (departed guests kept for their custom
  permissions, e.g. Admin – Chat's leftover "karinaaaaa"), so the number and the list disagreed. The global-admin
  groups `proj-admin`/`proj-superadmin`, attached to every group's chat, are hidden from the list.
- Files: `src/components/RightSidebar/RightSidebar.vue`, `src/components/RightSidebar/Participants/ParticipantsTab.vue`.
  PHP: no. Overlaps: 0037, 0038, 0048, 0053 (same files; 0059 applies after).

### 0060-add-to-calendar-checkbox-inline-room-link-note.patch
- What: Set Up a Meeting. "Add To My Calendar" is now a bold section title on its own line; the checkbox moved
  down to sit next to its helper text "Opens your personal calendar to add event". A bold, centred note
  "Attendees will receive their own calendar invites in the notification emails" closes the dialog body.
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0057, 0058 (same file; 0060 applies after).

### 0061-meeting-end-time-beside-start.patch
- What: Set Up a Meeting. End Time sits directly beside Start Time at the leading edge (left-aligned label), instead
  of being pushed to the trailing edge with its label right-justified (reverts 0056's placement).
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0056, 0057 (same file; 0061 applies after).

### 0062-room-link-note-flush-left.patch
- What: Set Up a Meeting. The "Attendees will receive their own calendar invites in the notification emails" note is flush left instead of centred
  (still bold).
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0060 (same note; 0062 applies after).

### 0063-split-set-up-meeting-next-meeting.patch
- What: the single meeting button is split in two. "Set Up a Meeting" (moderators who can schedule) opens the
  meeting form directly, with no dropdown. "Next Meeting" opens the upcoming-meetings dropdown; when a meeting is
  coming up it reads "Meeting <time>" as before. The dropdown no longer carries its own Set Up a Meeting button.
- Files: `src/components/CalendarEventsDialog.vue`. PHP: no. Overlaps: 0051, 0055, 0057 (same file; 0063 applies after).

### 0064-screening-backend.patch
- What: **"Screen a film"**, played by the server instead of a sharer's browser. A moderator (or a global admin) picks
  a video from Files in the call's top-bar menu. The screening service (`services/`, plan
  `docs/plans/talk-screening-backend.md`) prepares it once and then publishes it into the call as a screen share from
  a service account. Every viewer receives the same stream, and nobody's laptop or upload is in the path.
  - **Config** (spreed app config; the feature is off while either of the first two is empty):
    `occ config:app:set spreed commons_screening_backend_url --value=http://127.0.0.1:<port>`,
    `occ config:app:set spreed commons_screening_backend_secret --value=<shared secret> --sensitive`, and optionally
    `commons_screening_service_uid` (default `commons-screening`, display name "Screening"; it must exist as a Nextcloud
    user). This is separate from 0046's `commons_screening_rooms`: the backend works in **any** group or public room.
  - **Talk → service.** Every request carries `X-Commons-Screening-Random` (64 hex chars) and
    `X-Commons-Screening-Checksum` = hex HMAC-SHA256(secret, random + raw body). The empty string is the body for GET requests.
    The film itself is not uploaded. The service fetches it from a signed, Range-capable URL,
    `/ocs/v2.php/apps/spreed/api/v1/commons-screening/source?fileId&uid&exp&sig`, with `exp` = now + 6 h and
    `sig` = hex HMAC-SHA256(secret, "fileId|uid|exp"). That endpoint is public; a bad or expired signature gets 403
    and counts toward brute-force throttling.
  - **Endpoints** (`lib/Controller/CommonsScreeningController.php`, OCS v1 under `/apps/spreed/api/v1/commons-screening/`).
    All except `source` require a logged-in room moderator/owner **or** a global admin (`admin`, `proj-admin`,
    `proj-superadmin`), even one who is not in the room. They work only in group and public rooms.
    - `POST {token}/media`: `fileId`
    - `GET {token}/media/{mediaId}`
    - `GET {token}/media/{mediaId}/preview`: webm passed through with its Range headers; no CSRF, for `<video>`
    - `POST {token}/screenings`: `mediaId`, `countdownSeconds` 0-10
    - `GET {token}/screenings`
    - `GET {token}/screenings/{id}`
    - `POST {token}/screenings/{id}/control`: `action` start|pause|resume|seek|stop, `positionSeconds` for seek
    - `GET source`

    A screening whose `roomToken` is not `{token}` is reported as not found, so a moderator of one room cannot steer
    another room's film. Errors are `{"error":{"code","message"}}`. The codes are: `no_active_call` (409),
    `service_account_missing` (503), `service_account_not_allowed` (403), `file_not_found`, `not_allowed`,
    `not_configured`, `backend_unreachable` and `backend_error` (502).
  - **Service account.** Starting a screening first requires a running call. The account is then added to the room
    as a normal user, through `ParticipantService`, not SQL, and given call-join, publish-screen and lobby-ignore.
    **Caveat:** with `projecthub tier_enforcement` on (0016, off today), it would resolve as an observer. Starting
    then fails with `service_account_not_allowed` instead of a silent black screen. Add the account to the group's
    active tier before switching enforcement on.
  - **Admin dialog** (`src/components/CommonsScreening/ScreeningDialog.vue`, `LevelMeter.vue`,
    `src/services/screeningBackendService.js`). The flow:
    1. The Files picker opens, filtered to video.
    2. Preparation shows a progress bar with a plain ETA, polled every 2 s. The admin can close the dialog and it
       carries on.
    3. A preview plays in the admin's browser only.
    4. Start begins a 5-second countdown for everyone, then the film.
    5. While it plays: Pause/Resume; a seek slider that snaps to the service's `seekStepSeconds` at or before the
       point where the admin lets go; Stop, which asks for confirmation; and a stereo level meter animated from
       `levelsAhead`.

    The status is polled every 1 s. "Reconnecting…" shows while the service re-joins. Errors are in plain words:
    unsupported file, preparing failed, no call running, film connection lost. Reopening the dialog (after a
    reload, or by another moderator) reattaches to the room's running screening.
  - **Viewers.** The service account's screen is treated as a screening in every room: the screen is decoded in
    stereo (the 0046 subscriber answer) and cameras yield. It is labelled "Screening", not with the account's name,
    and has a visible full-screen button (the `<video>` element itself on iPhone Safari). The film is simulcast by
    the service and Janus never switches layers on its own, so each viewer runs its own layer governor every 2 s on
    the screen subscriber's stats:
    - The start layer is 2, or 1 on a window under 900 CSS px.
    - It steps down one layer on more than 4% loss over 4 s, on a new freeze, or when over 5% of decoded frames are
      dropped.
    - It steps back up one layer after 20 s clean, but never above the start layer.
    - The chosen layer is requested through `selectSimulcastStream`.

    0031/0045 still sample only camera peers, so they ignore the screen as before.
  - **Captions and mic warning.** Neither is affected. No patch subscribes captions to a `screen` stream (they
    subscribe only to `video`), so the film's soundtrack cannot reach captions. 0046's "film plays twice" mic warning
    watches only the *local* screen share, and the service account is never local.
  - After deploying: the controller is new, so Talk's route cache must be rebuilt. The app upgrade done by the deploy
    does this; otherwise run `occ maintenance:repair`.
  - Console: `[Commons] screening film layer -> N (loss|freeze|dropped-frames|clean)` on viewers.
- Files: `lib/Service/RoomFormatter.php` (`commonsScreeningBackend` = `{enabled, serviceUid, canStart}`),
  `src/utils/webrtc/webrtc.js`, `src/utils/webrtc/simplewebrtc/peer.js`, `src/components/CallView/CallView.vue`,
  `src/components/CallView/shared/ScreenShare.vue`, `src/components/TopBar/TopBar.vue`,
  `src/components/TopBar/TopBarMenu.vue`. Overlay: `lib/Controller/CommonsScreeningController.php`,
  `lib/Commons/ScreeningBackend.php`, `lib/Commons/ScreeningStreamResponse.php`, `src/utils/screeningBackend.js`, plus the
  dialog files above. PHP: yes. Overlaps: 0046 (same viewer hooks; 0064 applies after), 0031/0045 (CallView).

### 0065-receive-governor-no-local-cpu.patch
- What: the receive governor (0031/0045/0047) no longer reads this viewer's own encoder CPU. Before, a busy local
  encoder (the owner's camera, screen share or a noisy CPU) pushed the level down, so everyone else's tiles stepped
  down for a problem on the viewer's side. `aggregateSample` now uses inbound reports only; `startGovernor` receives
  just the remote peer connections (CallView's `getPeerConnections` maps `callParticipantModels` only).
- Files: `src/utils/webrtc/ReceivedVideoQualityGovernor.js`, `src/components/CallView/CallView.vue`.
- Tests: `tests/receive-governor-no-local-cpu.test.mjs` (rebuilds the governor from 0031+0045+0047+0065).
- Overlaps: 0031, 0045, 0047 (governor and CallView).

### 0066-call-meeting-buttons.patch
- What: Set Up a Meeting / Next Meeting are available during a call, styled for the dark in-call bar. Below
  `MEETING_BUTTONS_COLLAPSE_WIDTH` (720 CSS px) they move into the conversation "..." menu. The decision is
  `collapseMeetingButtons` in `overlay/src/utils/commonsMeetingButtons.js`.
- Files: `src/components/CalendarEventsDialog.vue`, `src/components/TopBar/TopBar.vue`,
  `src/components/TopBar/TopBarMenu.vue`. Overlay: `src/utils/commonsMeetingButtons.js`.
- Tests: `tests/in-call-meeting-buttons.test.mjs`.
- Overlaps: 0063 (same buttons), 0055/0061 (top bar order).

### 0067-grid-max-sixteen.patch
- What: the paginated grid holds at most 4 x 4 (16 tiles). `VideosGrid` caps `columnsMax`/`rowsMax` at
  `GRID_MAX_COLUMNS`/`GRID_MAX_ROWS` (4). The stripe is one row and is not capped. Dpi-aware minimum tile sizes are
  unchanged.
- Files: `src/components/CallView/Grid/VideosGrid.vue`. Overlay: `src/utils/callTiling.js` (constants).
- Overlaps: 0044 (grid follows speaker), 0068 (large meeting replaces this grid above the threshold).

### 0068-large-meeting-layout.patch
- What: above the threshold `chooseLayout` (`overlay/src/utils/callTiling.js`) selects a large meeting. Its main
  area is a 2 x 2 of tiles (1 x 2 on a narrow call), with the rest in a scrolling strip: right edge at width >= 600,
  bottom strip otherwise. Main tiles follow recent speakers (`touchRecency`, `pickMainTiles`). Clicking a strip tile
  promotes it. Only on-screen strip tiles mount video (`stripVisibleRange`), so the others get no video.
  - Governor roles: main = top layer (`commonsSpatialFor`), strip = `SIMULCAST.LOW`, for the large meeting only.
  - `LargeMeetingGrid.vue` is an overlay component. Styles sit on wrappers; the child gets width/height only through
    `.video` selectors within the scoped style.
  - Not used when `devMode` is on or in the sidebar.
- Files: `src/components/CallView/CallView.vue` (ResizeObserver size, `commonsLayout`, `commonsLargeMeetingActive`, role
  in `adjustSimulcastQualityForParticipant`). Overlay: `src/components/CallView/Grid/LargeMeetingGrid.vue`,
  `src/utils/callTiling.js`.
- Tests: `tests/call-tiling.test.mjs` (phone to 2560x1440; counts 1, 2, 4, 5, 9, 16, 17, 40).
- Overlaps: 0031/0045/0047 (governor), 0067 (grid caps), 0044 (speaker order).
- Not verified: multi-party calls in a real browser, Firefox, Safari, and screenshots at the four sizes.

### 0069-lint-top-bar-and-calendar-imports.patch
- What: import ordering and a JSDoc block that ESLint requires, in `TopBar.vue`, `TopBarMenu.vue` and
  `CalendarEventsDialog.vue`. No behaviour change. Split out of 0068 so the layout patch stays reviewable.
- Files: `src/components/TopBar/TopBar.vue`, `src/components/TopBar/TopBarMenu.vue`,
  `src/components/CalendarEventsDialog.vue`.
- Overlaps: 0066 (same top bar and dialog files).
- Not verified: ESLint run on the final tree (only the three files were checked).

### 0070-tile-drag-swap.patch
- What: in the paginated grid and the large-meeting strip, a viewer can drag one tile onto another to swap them.
  The order is per viewer and per room, kept in localStorage `commons.callTileOrder` and pruned after 7 days. Pure
  logic in `overlay/src/utils/tileOrder.js` (`applyTileOrder`, `swapTiles`, `moveTile`, `loadTileOrder`,
  `saveTileOrder`, `pruneTileOrders`). It also folds in the CallView and VideosGrid import-order lint fixes.
- Files: `src/components/CallView/Grid/VideosGrid.vue`, `src/components/CallView/CallView.vue`. Overlay:
  `src/utils/tileOrder.js`, `src/components/CallView/Grid/LargeMeetingGrid.vue`.
- Tests: `tests/tile-order.test.mjs`.
- Overlaps: 0044 (speaker order), 0067 and 0068 (grid and large meeting).
- Verified: in the harness, dragging peer 1 onto peer 3 reorders the grid, and the saved order is written to
  localStorage. Not verified in a real call.

### 0071-chat-participants-drawer.patch
- What: the Participants and Search chat tabs are removed where the Chat tab is present. Participants becomes a
  drawer inside the Chat tab: a toggle in the chat header with the participant count (`aria-expanded`,
  `aria-controls`), a persistent "Search chat" field, and the reused participants list. The drawer does not block the
  composer. Open state is stored in localStorage `commons.chatParticipantsDrawer`. Esc closes it, focus moves into it on
  open and back to the toggle on close. It is rendered only for the sidebar chat (not the thread view).
- Files: `src/components/ChatView.vue`, `src/components/RightSidebar/RightSidebar.vue`. Overlay:
  `src/components/ChatParticipantsDrawer.vue`, `src/utils/chatDrawer.js`.
- Tests: `tests/chat-drawer.test.mjs` (open state read and write).
- Overlaps: 0020 (participants window), 0053 (search tab), 0059 (participant count).
- Verified: in the harness, drawer open and closed at 1280x800, 1920x1080 and 390x844. Not verified with the real
  ChatView, thread view, ProjectHub projectChat or screen readers.

### 0072-sidebar-resize.patch
- What: the right sidebar can be resized from its inner edge. Width is stored per browser in localStorage
  `commons.sidebarWidth`, clamped to a minimum of 280 px and a maximum of 50% of the viewport. Double-click resets to
  360 px. Arrow keys move it by 16 px (64 with Shift), Home and End go to the limits. The handle is
  `role="separator"` with `aria-valuenow/min/max`. The sidebar has no inline width on mobile, and the call tiling
  observes its size with a ResizeObserver. `NcAppSidebar` (`@nextcloud/vue` 9.9.0) has no resize or width prop, so
  the width is set through its inline style. Pure logic in `overlay/src/utils/sidebarWidth.js`.
- Files: `src/components/RightSidebar/RightSidebar.vue`. Overlay: `src/components/SidebarResizeHandle.vue`,
  `src/utils/sidebarWidth.js`.
- Tests: `tests/sidebar-width.test.mjs` (clamp, reset, keys, persistence).
- Verified: in the harness, min (280), default (360) and max (50% of viewport) at 1280x800 and 1920x1080. Not
  verified: the handle's placement inside the real NcAppSidebar.

### 0073-grid-flow-layout.patch
- What: plain grids up to 16 tiles (self included, 4 x 4 at most). Upstream's fit reserved the last cell for self and
  left it empty mid-row (5 people in a 3 x 2 grid put self in the sixth cell). Now every row is full except the last,
  which is centred, and all tiles share one size, self included and last.
  `flowLayout` in `overlay/src/utils/callTiling.js` searches every row count, takes the fewest columns for it, keeps
  the shape with the largest tile area whose tiles are at least 224 x 126 (16:9; divided by the device pixel ratio),
  and returns null when no shape of at most 4 x 4 keeps that minimum. `chooseLayout` then uses a large meeting.
  Results: 9 on 1280 x 800 (680 px grid) is 3 x 3; 9 on a 920 px stage is 3 x 3; 16 on 1920 x 1080 is 4 x 4; 17 or
  more is a large meeting, and so is any window too small for the minimum.
- Files: `src/components/CallView/Grid/VideosGrid.vue` (`commonsFlow` prop; flow shape in `makeGrid`; `.commons-flow`
  flex rules), `src/components/CallView/CallView.vue` (`commonsFlow` computed, passed to the grid). Overlay:
  `src/utils/callTiling.js` (`flowLayout`, `chooseLayout`).
- Tests: `tests/flow-layout.test.mjs` (5 and 7 tiles: full rows, centred last row, one tile size, self last; 9 at
  1280 x 800 and 920 px is 3 x 3; 16 at 1920 x 1080 is 4 x 4; 17+ is large; a tiny window is large).
  `tests/call-tiling.test.mjs` mode table updated to the same minimum.
- Overlaps: 0067 (grid caps, unchanged: at most 4 x 4), 0068 (large meeting still used when the tiles do not fit),
  0070 (drag order is kept).
- Verified: harness screenshots of 4 / 9 / 16 / 30 at 1280 x 800 and 1920 x 1080, sidebar open and closed. 16 is a
  4 x 4 grid at both sizes; 30 is a large meeting.
- Not verified: real video tiles and multi-party calls in a browser; Firefox and Safari.
### 0074-chat-drawer-everywhere.patch
- What: the participants drawer is on every chat, not only the in-call sidebar. Outside a call the main chat shows
  the same toggle (people icon with count) and drawer (chat search, then the participants list with filter and actions),
  and the sidebar no longer has a Participants or Search tab in any state. A call or project room keeps its sidebar
  chat and drawer; the main chat then has none, so there is one drawer on screen. A thread view has no drawer.
  Deep links and calls that ask for 'participants' or 'search' (Add participants, mentions, the header search) open the
  drawer instead, through `requestChatDrawerOpen` (a window event, plus the stored open state for a drawer that mounts
  later). Sidebar fallbacks that used to land on Participants now land on Shared items.
- Files: `src/components/ChatView.vue` (`showChatDrawer` computed, `sidebarChatShown` prop, drawer gated by
  `chatDrawerVisible`), `src/components/RightSidebar/RightSidebar.vue` (Participants and Search messages tabs removed,
  `activeTab` routing, `handleUpdateState('search')` opens the drawer), `src/views/MainView.vue` (participant
  search and add flags for the main chat, same rules as the sidebar). Overlay: `src/utils/chatDrawer.js`
  (`chatDrawerVisible`, `requestChatDrawerOpen`), `src/components/ChatParticipantsDrawer.vue` (listens for the open event).
- Tests: `tests/chat-drawer.test.mjs` (main chat out of a call shows the drawer; sidebar chat in a call shows it; main
  chat is hidden while the sidebar has chat; thread view hides it in both places; the open request stores and dispatches).
- Overlaps: 0071 (the drawer and the Chat tab it sits in), 0072 (sidebar resize, unchanged).

### 0075-sidebar-collapse-arrow-centred-title-drawer-search.patch
- What: in-call sidebar polish asked for during the 2026-12-09 Showcase. (1) The sidebar's close **X** is a
  right-facing **collapse arrow** (`ArrowCollapseRight`), labelled "Collapse sidebar". `NcAppSidebar` has no slot or
  prop for that button and resolves its icon by the local component name `IconClose`, so the overlay subclass
  `CommonsAppSidebar.js` (`extends: NcAppSidebar`, same `__scopeId` so its scoped styles still apply) registers the arrow
  under that name; no CSS hides anything. (2) The room name in the sidebar header is **centred** (start padding
  mirrors the end padding that keeps clear of the arrow). (3) The participants drawer (0071/0074) loses its people
  toggle, whose count was every attendee the room ever had (67 in the Showcase room while 3 were in the call), so the
  drawer is always shown. Its order is now the participants list, then a **clear divide** (3 px accent rule plus a
  shadow onto the messages), then **chat search** as a raised card above the messages; search results drop down over
  the chat and the card never covers a message or the pinned message. A deep link or the header search
  (`requestChatDrawerOpen`) now focuses the chat search instead of opening the drawer. The stored open state
  (`commons.chatParticipantsDrawer`) is no longer read.
- Files: `src/components/RightSidebar/RightSidebar.vue`, `src/components/RightSidebar/RightSidebarContent.vue`.
  Overlay: new `src/components/RightSidebar/CommonsAppSidebar.js`; `src/components/ChatParticipantsDrawer.vue`.
- PHP: no. Endpoint: none. Overlaps: 0071, 0072, 0074 (`RightSidebar.vue`), 0053 (`RightSidebarContent.vue`).
- Tests: `tests/sidebar-collapse-drawer.test.mjs` (static checks: the subclass keeps NcAppSidebar's scope id and maps
  `IconClose` to the arrow; the drawer has no toggle and orders people, divide, search).
- Verify by hand: in a call, the sidebar header shows the room name centred and a right-facing arrow at the trailing
  edge whose tooltip reads "Collapse sidebar"; clicking it collapses the sidebar and the chat button reopens it. The
  Chat tab shows participants first, a visible accent divide, then the search card; typing a search shows results
  over the chat with the card above them; the first message and a pinned message are not covered. Check light and
  dark themes, and a narrow (mobile) window.

### 0076-mic-noise-gate.patch
- What: a conservative, Zoom-style **microphone noise gate** on the local mic track, after Talk's own noise
  suppression. It attenuates keyboard clacks, mouse clicks and desk taps, and the low-level background between
  phrases, and never mutes. When in doubt it passes audio.
  - **Gate** (downward expander with hysteresis). It opens only after three consecutive 4 ms segments (12 ms) each
    carry power above **-48 dB** and the weakest is within 6 dB of the strongest. A click is a burst of a few ms or a
    fast decay, so it cannot fill all three; speech (vowels, fricatives, the vowel after a plosive) does. It stays
    open while the 20 ms envelope is above **-54 dB** (6 dB hysteresis), with **250 ms hold**; voiced
    (low-frequency dominated) energy keeps it open down to -60 dB. Closed gain is the **-18 dB floor**. Attack
    ~5 ms, release ~200 ms (time to 95%).
  - **Lookahead.** The audio is delayed **18 ms** (> 12 ms decision + 5 ms attack), so an onset that opens the gate is
    already open when its first sample leaves the delay line; onsets are not chopped. This is the added mic latency.
  - **Click ducker** for clicks landing on speech (gate already open): a burst mostly above 3 kHz and 12 dB over the
    long-term HF background ducks **-6 dB** for at most **10 ms** (fast attack, ~8 ms release). A sustained fricative
    is ducked only for its first 10 ms at most.
  - Inputs are sanitised (NaN/Inf/absurd values become 0), denormals are flushed, gain never exceeds unity.
  - **Scope.** Only the local microphone track: the node sits between `_noiseSuppressor` and the two stream sinks in
    `localmedia.js`. The speaking monitor keeps its direct feed. Screen-share audio (`getscreenmedia.js`), the
    screening-room film path (0046/0064), shared media and recordings are never routed through it. It is also
    bypassed while `isScreeningRoom()` (0046) is true.
  - **Off switch.** Follows the noise-suppression setting (Advanced audio settings): the gate runs for Basic and
    Advanced and is a **clean passthrough (the raw track object, no AudioContext)** when it is Off
    (`noiseSuppression === 'false'` and model `none`). Re-evaluated whenever a new mic track arrives, which is what
    changing that setting causes. While the worklet loads, or if it fails to load, the raw track is the output.
- Files: `src/utils/webrtc/simplewebrtc/localmedia.js` (patch); overlay `src/utils/noiseGate.js` (pure DSP and the
  `commons-noise-gate` AudioWorklet processor in one self-contained file, because rspack emits a `new URL(...)` target
  as a raw asset and does not bundle its imports, same as the RNNoise worklet), overlay
  `src/utils/media/pipeline/NoiseGate.js` (the pipeline node; one shared AudioContext, 3 s teardown like
  `NoiseSuppressor`). The build emits `js/noiseGate.js`.
- PHP: none.
- Overlaps: `localmedia.js` is touched by no other patch in the series today.
- Endpoint: none.
- Tests: `tests/noise-gate.test.mjs` (DSP on synthetic signals: sustained voiced speech < 1 dB loss, onset not
  clipped, a 60 ms fricative-like burst passes, 2-5 ms clicks at pause level >= 10 dB down from a cold start and after
  speech, typing, clicks over speech leave speech within 3 dB, noise floor goes to the -18 dB floor and not to
  zero, 250 ms hold, hysteresis, NaN/Inf/denormal safety across block sizes, block-size independence, bit-exact
  passthrough; plus static checks of the wiring).
- Verify by hand: not done yet, no real-microphone listening has been done. In a call with Advanced noise
  suppression: type and click near the mic while silent (should be clearly quieter), then speak with the keyboard
  going (speech unchanged, no clipped first syllable, plosives "p/t/k" intact); soft trailing words at the end of a
  sentence; switch noise suppression to Off and confirm the sent track is the raw mic (`chrome://webrtc-internals`
  audio level, no `commons-noise-gate` node). Screen-share a tab with audio and confirm it is not gated.
  To retune, edit `DEFAULTS` in `src/utils/noiseGate.js` (thresholds are dB re full scale).

### 0077-no-personal-copy-in-group-rooms.patch
- What: Set Up a Meeting no longer offers "Add To My Calendar" in a group (project) room, and never saves the
  organiser's personal copy there. The meeting already goes to the group calendar, which the organiser sees, so the
  copy only showed the meeting twice (found 2026-12-09: Karina's Podcast and All Members meetings; both twins moved to
  her Calendar trash, backup `/home/slrevoy/backups/calendar-twins.pre-delete-*.json`). Outside a project room (no
  ProjectHub `talk-calendars` -> `project`) the option and its copy are unchanged. The invitees' own copies, which
  Nextcloud delivers with each invitation, are kept on purpose: they carry the Accept/Decline replies.
- Also: in a group room the Upcoming meetings list links a meeting that is in the group calendar to the group's
  Calendar page (`/apps/projecthub/p/{id}/schedule`, from the new `projectId` in ProjectHub's `talk-calendars`
  answer) instead of the stock Calendar app, so the group's Calendar tab and Talk lead to the same place. Meetings
  in other calendars, and every meeting when ProjectHub is older than 1.42 (no `projectId`), keep upstream's link.
- Files: `src/components/CalendarEventsDialog.vue` (`offerMyCalendarCopy`, `projectPageUrl`). PHP: no. Endpoint:
  reads ProjectHub `GET /apps/projecthub/api/talk-calendars` (`projectId`).
  Overlaps: 0057, 0060 (same file; 0077 applies after).
- Tests: `tests/no-personal-copy.test.mjs` (static: the section and the save both depend on `offerMyCalendarCopy`,
  which is false whenever a project calendar was found).
- Verify by hand: in a group room's Set Up a Meeting there is no "Add To My Calendar" section and the saved meeting
  appears once in /apps/calendar; in a one-to-one or non-project room the section is there and the copy is saved.

### 0078-shared-items-button-collapsible-participants-self-tile-drag.patch
- What: sidebar and call polish asked for on 2026-12-09.
  1. **Shared items is a pop-up button, not a tab.** Wherever the sidebar has a Chat tab (in a call, or a project
     room on desktop) there is no Shared items tab. A small Shared items button sits **just before the
     microphone** in the call controls, and out of a call in a project room beside the Call button. It opens a
     pop-up with the sidebar's own `SharedItemsTab` (threads, media, files, links, polls, "Show all"), loaded each
     time it opens. The pop-up closes on an outside click, but not on clicks inside a dialog or viewer it opened
     ("Show all", a file preview), which closing would unmount. "Show threads" opens the sidebar on Threads
     (`commons-show-threads` window event).
  2. **No room name over the sidebar chat** (`RightSidebarContent` `hideName`; the top bar already names the room).
  3. **No Chat tab button**: with Shared items gone the Chat tab is usually the only tab, so `NcAppSidebar` shows
     no tab bar; a small centred **"Chat"** title sits above the chat search instead (sidebar chat only, via the
     `chatView:isSidebar` injection).
  4. **Participants** is a Zoom-style collapsible section under a "Participants (n)" heading (n = people in the
     call right now, no number when nobody is), **collapsed by default** every time. The heading is a button with
     `aria-expanded`/`aria-controls`; the participant search appears under it when expanded. "Add participants",
     mentions and deep links that ask for participants expand it (`requestChatDrawerOpen(storage, section)`).
  5. The divide between participants and chat is **6 px** (was 3).
  6. **Own tile in the drag order (fixes 0070 in a two-person call).** The viewer's own tile (`LocalVideo`) is drawn
     outside the peers' list and had no tile id, so dropping a peer on it did nothing, and in a two-person call it
     is the only target. It now has id `__self` (`SELF_TILE_ID`), is draggable and a drop target, and every tile
     on the page gets a CSS `order` from `pageTileCssOrder`; upstream's `.video:last-child` column pin is lifted
     once the own tile has moved.
- Files: `src/components/RightSidebar/RightSidebar.vue`, `src/components/RightSidebar/RightSidebarContent.vue`,
  `src/components/TopBar/TopBar.vue`, `src/components/TopBar/TopBarMediaControls.vue`,
  `src/components/CallView/Grid/VideosGrid.vue`. Overlay: new `src/components/TopBar/TopBarSharedItems.vue`;
  `src/components/ChatParticipantsDrawer.vue`, `src/utils/chatDrawer.js`, `src/utils/tileOrder.js`.
- PHP: no. Overlaps: 0070 (tile order), 0071/0074/0075 (drawer, sidebar), 0059 (in-call count).
- Tests: `tests/shared-items-drawer-self-tile.test.mjs`; `tests/sidebar-collapse-drawer.test.mjs` updated (count,
  6 px).
- Verify by hand: two-person call, drag the other tile onto yours and back; Shared items button left of the mic
  opens the pop-up, "Show all" stays open; sidebar has no room name and no tab bar, "Chat" above the search;
  Participants collapsed, opens on click; Add participants expands it. Light and dark, narrow window.

### 0079-chat-section-collapse-private-messages.patch
- What: collapsible Chat section and Zoom-style private messages (asked for on 2026-12-09).
  1. **Chat collapses like Participants.** The small "Chat" title is now a toggle with a chevron. The two sections
     share one state (`useCommonsChatSections`, `chatSections.js`):
     - Participants open with Chat collapsed: participants fill the sidebar.
     - Collapsing the last open section folds the sidebar to the side. It reopens on the chat, with participants
       collapsed again.
     - A collapsed Chat hides the messages, the scroll-to-bottom button and the composer.
  2. **The folded sidebar's reopen button reads "Expand Chat"** beside its arrow. `NcAppSidebar`'s toggle uses
     our `commons-expand-chat-toggle` class, and `--app-sidebar-offset` is widened to fit it. Project rooms can be
     folded too, where before the sidebar was always open there (`commonsFolded`). The fold resets on a room change
     or when a call starts or ends.
  3. **Private messages.** Available in members' group and public rooms, for signed-in members; not for guests,
     remote rooms or read-only rooms. A "To:" row above the composer has an **Everyone** toggle (pressed by
     default):
     - Un-pressing it opens a picker of the **people in the call right now** (`inCallRecipients`; asked for on
       2026-12-09), or "No one else is in the call". Picking one replaces the room composer with a private
       composer and a "Privately to {name}" chip. Incoming private messages still show from any room member.
     - Messages go to Talk's own **1:1 conversation** with that member (`createOneToOneConversation`, then
       `postNewMessage`), so there is no server change. They stay readable later in the 1:1.
     - The room shows a private log of messages, "Privately to/from {name}", for this session only.
     - Incoming messages come from the 1:1's `lastMessage`, from room members, sent after the chat opened.
       A Talk notification refreshes that conversation at once.
     - The same pick happens on:
       - "Message privately" in a participant's menu, or a click on their row;
       - a click on an author's name in the chat;
       - the message menu's "Reply privately", which now stays in the room instead of leaving for the 1:1.
- Files: `src/components/ChatView.vue`, `src/components/RightSidebar/RightSidebar.vue`,
  `src/components/RightSidebar/Participants/ParticipantItem.vue`,
  `src/components/MessagesList/MessagesGroup/MessagesGroup.vue`,
  `src/components/MessagesList/MessagesGroup/Message/MessageButtonsBar/MessageButtonsBar.vue`. Overlay: new
  `src/components/CommonsPrivateChat.vue`, `src/composables/useCommonsChatSections.js`,
  `src/composables/useCommonsPrivateChat.js`, `src/utils/chatSections.js`, `src/utils/privateChat.js`;
  `src/components/ChatParticipantsDrawer.vue`.
- PHP: no. Overlaps: 0071/0074/0075/0078 (drawer, sidebar).
- Tests: `tests/chat-sections-private-chat.test.mjs`; `tests/shared-items-drawer-self-tile.test.mjs` updated.

### 0080-drawer-strip-shared-section-resizable-private-colours.patch
- What: chat drawer and private-message polish, asked for on 2026-12-09.
  1. **Folded drawers become a black strip in the top bar** (removed by 0083 on 2026-12-09). On desktop, when every drawer is collapsed (or the
     sidebar is folded with its arrow), the sidebar does not leave a reopen button at the side. A black strip
     (`CommonsDrawerStrip`) takes the end of the top bar, beside Set up a meeting / next meeting:
     - It is flush with the bar's height and the page edge, as wide as the sidebar (`strip.width`), in a
       slightly smaller font.
     - It has a drop-down for each drawer: **Participants (n)**, **Shared items** and **Chat**, with an unread dot
       on Chat. Picking one opens the sidebar on that drawer alone (`onlySection`,
       `commons-chat-sections-unfold`).
     - `NcAppSidebar` gets `noToggle`, so its toggle and `--app-sidebar-offset` go away. Phones keep 0079's
       "Expand Chat" button.
  2. **Shared items is a drawer too**, between Participants and Chat, collapsed by default. It holds the
     sidebar's `SharedItemsTab` and loads the overview each time it opens. The pop-up button beside the
     microphone (0078) stays.
  3. **Drawers slide and resize.**
     - Sections slide open and shut (`commons-slide`, off with reduced motion).
     - Every open section above the lowest open one has its own height. Drag the divide under it
       (`CommonsSectionResizer`; arrow keys, Home/End; double-click resets). Since 2026-12-09 the divide is a plain 1 px
       neutral line (no purple rule); a grip shows on hover or focus and the height is saved per browser
       (`commons.chatSection.height.<section>`).
     - Heights are clamped so the filling section and every heading keep room (`sectionMaxHeight`, followed with
       a `ResizeObserver`). The lowest open section fills the rest.
  4. **The "Everyone" picker is a pop-up over the sidebar**, anchored to the right edge of the To: row and
     opening upward (at most the sidebar's width, 340 px). It replaces the centred dialog; Escape or an outside
     click closes it.
  5. **Private messages are colour-coded per person.**
     - Each person gets a random colour, distinct from the others in the room while the 8 colours last
       (`assignPrivateColor`, all 6:1 or better with white text).
     - The log is grouped by person (`groupPrivateItems`), and each group is edged and tinted in that person's
       colour under a "Privately with {name}" pill.
     - The recipient chip and the private composer take the same colour.
- Files: `src/components/TopBar/TopBar.vue`, `src/components/RightSidebar/RightSidebar.vue`. Overlay: new
  `src/components/TopBar/CommonsDrawerStrip.vue`, `src/components/CommonsSectionResizer.vue`;
  `src/components/ChatParticipantsDrawer.vue`, `src/components/CommonsPrivateChat.vue`,
  `src/composables/useCommonsChatSections.js`, `src/composables/useCommonsPrivateChat.js`, `src/utils/chatSections.js`,
  `src/utils/privateChat.js`.
- PHP: no. Overlaps: 0075/0078/0079 (drawer, sidebar folding, private messages).
- Tests: `tests/chat-sections-private-chat.test.mjs`; `tests/shared-items-drawer-self-tile.test.mjs` and
  `tests/sidebar-collapse-drawer.test.mjs` updated (the divide is the resizer).

### 0081-remove-shared-items-button.patch
- What: removes 0078's Shared items pop-up button. It was beside the microphone in a call and beside the call button
  in project rooms. Shared items is now only the drawer in the sidebar (0080), or the black strip's Shared items
  drop-down when the sidebar is folded. Rooms without the sidebar chat (other rooms, phones) keep the stock Shared
  items tab. The overlay `TopBarSharedItems.vue` is deleted.
- Files: `src/components/TopBar/TopBar.vue`, `src/components/TopBar/TopBarMediaControls.vue`,
  `src/components/RightSidebar/RightSidebar.vue` (comment only).
- PHP: no. Overlaps: 0078, 0080.
- Tests: `tests/shared-items-drawer-self-tile.test.mjs`.

### 0082-empty-call-wait-message.patch
- What: alone in a call, the empty space reads **"Please wait for others to join"** (was "Waiting for others to join
  the call …"; one-to-one rooms keep "Waiting for {user} …"). Guests (`PARTICIPANT.TYPE.GUEST`) get only that line, with
  no "Share this link to invite others!" prompt and no Copy link button. Guest moderators and members are unchanged.
  Overlay polish shipped in the same change (2026-12-09):
  - The Chat drawer heading is a full-width, left-aligned, bold heading like Participants and Shared Items (it was
    small and centred).
  - "Shared items" is now "Shared Items" in the drawer and the top-bar strip.
  - The divide between drawers is a plain 1 px neutral line (the 6 px purple rule is gone). It still resizes, and a
    grip shows on hover or focus.
- Files: `src/components/CallView/shared/EmptyCallView.vue`. Overlay: `src/components/ChatParticipantsDrawer.vue`,
  `src/components/TopBar/CommonsDrawerStrip.vue`, `src/components/CommonsSectionResizer.vue`.
- PHP: no. Overlaps: 0078, 0080.
- Tests: `tests/chat-sections-private-chat.test.mjs`, `tests/shared-items-drawer-self-tile.test.mjs`,
  `tests/sidebar-collapse-drawer.test.mjs`.

### 0083-drawers-stay-in-sidebar-collapse-arrow.patch
- What: sidebar changes asked for on 2026-12-09.
  1. **The drawers stay in the sidebar.** 0080's black top-bar strip is gone. Collapsing the last open drawer leaves
     the three headings (Participants, Shared Items, Chat) collapsed at the top of the sidebar, which keeps its
     place and width and is otherwise empty. `toggleChatSection` allows any combination, including none open; the
     fold/unfold events and `onlySection` are removed, and the overlay `CommonsDrawerStrip.vue` is deleted.
  2. **The collapse arrow is back.** 0075's right-facing arrow ("Collapse sidebar") shows in the sidebar's top-right
     corner, under the user menu. It was never visible in project rooms, because ProjectHub's `bar.css` hid
     `.app-sidebar__close` there; ProjectHub 1.48.2 stops hiding it, and drops the 42 px sidebar-header row
     `talk.css` reserved at 601-1279 px for the in-sidebar search that 0074/0075 moved into the drawer. The arrow
     folds the sidebar; it reopens from 0079's "Expand Chat" button (`NcAppSidebar` no longer gets `noToggle`).
     That button had never laid out on desktop: NcButton's icon-only rule (width `!important`, more specific) kept
     it at 34 px so its label spilled over Settings, and NcContent's `.content:has(.app-sidebar__toggle)` reset the
     top bar's `--app-sidebar-offset` below 0079's body-level value. 0083 outranks the first (`:not(#…)`) and sets
     the offset on `.content` too: at 1440 px the button is 137 px wide and clears Settings by 21 px.
  3. **"Everyone" lines up with the message box.** The To: row uses the composer's columns: "To:" in a column as wide
     as the "+" menu (`--default-clickable-area`), the same grid-baseline gap, the same inset (one grid baseline in
     the sidebar, `commons-private-chat--sidebar`), and the composer's `$messages-input-max-width`, centred. The left
     edge of Everyone (or the recipient chip) is the left edge of the message box.
- Files: `src/components/RightSidebar/RightSidebar.vue`, `src/components/TopBar/TopBar.vue`. Overlay:
  `src/utils/chatSections.js`, `src/composables/useCommonsChatSections.js`, `src/components/ChatParticipantsDrawer.vue`
  (comment), `src/components/CommonsPrivateChat.vue`; deletes `src/components/TopBar/CommonsDrawerStrip.vue`. ProjectHub:
  `css/bar.css`, `css/talk.css` (1.48.2).
- PHP: no. Overlaps: 0075, 0079, 0080, 0081 (sidebar, top bar, private messages).
- Tests: `tests/chat-sections-private-chat.test.mjs`.
- Verify by hand: in a project room, collapse all three drawers: the sidebar stays, headings at the top, nothing in
  the top bar. The arrow at the sidebar's top-right folds it and "Expand Chat" reopens it. The left edge of Everyone
  is the left edge of the message box.

### 0084-departed-grace-period.patch
- What: a participant whose connection drops stays in the Participants list for 120 s (with Talk's offline styling)
  before 0038 (guests) or 0048 (public-room members) hides them. On 2026-12-10, in the showcase, phones dropped
  their signaling connection on every app switch or screen lock and reconnected seconds later, so people flickered
  out of the list and back. The ParticipantsTab instance records when it last saw each participant present
  (a session or in the call); a participant it never saw present (for example after a page load) is hidden at once,
  as before. A 10 s tick re-evaluates the list so an expired grace period takes effect without a refetch.
- Files: `src/components/RightSidebar/Participants/ParticipantsTab.vue`. Overlay: `src/utils/departedGrace.js`
  (new). PHP: no. Overlaps: 0037, 0038, 0048, 0059 (same filter chain).
- Tests: `tests/departed-grace.test.mjs`.
- Verify by hand: in a public room, a phone guest switches apps for 30 s: they stay listed (offline) and come back
  without a new entry. After more than 2 minutes away they leave the list.

### 0085-guest-identity-survives-reloads.patch
- What: a guest keeps the same identity in a public room when they come back from the same browser, instead of
  becoming a new guest. Upstream ties a guest only to the PHP session; iOS Safari loses the session cookie when it
  evicts a backgrounded tab, so on 2026-12-10 returning guests showed up twice (Cagle, Tao). Every successful guest
  join now sets `commons_guest_<token>` (30 days, refreshed on each join, HttpOnly, Secure, path = webroot). Its value
  is `<actorId>.<issuedAt>.<HMAC-SHA256>` keyed with the instance `secret` and covering the room token, the actor
  id, the issue time and a hash of the room's password hash. A later join with no session guest reclaims that
  attendee (same name, lobby admission, chat history); a banned actor is refused with upstream's `ban` error.
  Changing the room password invalidates every outstanding cookie, so a reclaimed guest never skips a new password.
  The actor id other participants can see is useless without the signature.
  Fails open: any exception in the reclaim or cookie step is logged (`Commons 0085 GuestIdentity::…`) and the
  join continues exactly as upstream.
- Files: `lib/Controller/RoomController.php` (`joinRoom`). Overlay: `lib/Commons/GuestIdentity.php` (new).
  PHP: yes. Overlaps: 0021 (`joinRoom`; the reclaim runs above the password block, 0021's re-entry below it).
- Known gap (upstream): `BotService` and the system-message listener derive a guest's actor id as
  `sha1(current session id)`, which is already wrong for any guest reusing an attendee (upstream's own
  previous-participant path, 0021 re-entry) and now also for reclaimed guests. It only affects attribution of
  bot-visible actors and guest-triggered system messages such as a file share.
- Tests: `tests/guest-identity.test.mjs` (real PHP via `tests/php/guest-identity.php`, docker fallback).
- Verify by hand: open the public link in a private window, join as "Test", close the window's tab but not the
  window, delete only the `nc_session_id`/`oc*` session cookies, reopen the link: you join as the same "Test" entry,
  not a second one. Ban that guest, repeat: refused. Change the room password, repeat: password prompt, then a new
  guest.

### 0086-call-wake-lock.patch
- What: the screen wake lock lasts the whole call. Upstream `useWakeLock()` (CallView `setup`) requested it once;
  browsers release a wake lock whenever the page is hidden, so after a phone's first app switch nothing kept the
  screen on, the phone auto-locked, the page was suspended and the participant dropped out of the call. The overlay
  helper requests it again each time the page becomes visible, coalesces overlapping requests, releases a lock that
  arrives after the call ended, and swallows every failure. It also covers the recording browser, which mounts
  CallView too (as upstream already did).
- Files: `src/components/CallView/useWakeLock.ts`. Overlay: `src/utils/callWakeLock.js` (new). PHP: no.
  Overlaps: none.
- Tests: `tests/call-wake-lock.test.mjs`.
- Verify by hand: on a phone in a call, switch to another app and back, then leave the phone untouched longer than
  its auto-lock time: the screen stays on.

### 0087-raise-hand-queue.patch
- What: a Zoom-style queue of raised hands, asked for on 2026-12-10. Talk already had the hand button and already
  sorted raised hands first (by time) among in-call participants, but nothing showed the line at a glance and only
  the participant could lower their own hand. In a call, while any hand is up, a panel pinned at the top of the
  sidebar (above Participants, Shared items and Chat, so it shows whichever is open) lists "N raised hands",
  numbered first raised first, with the minutes each has waited. A participant in the call from two sessions is one
  entry. Everyone can lower their own hand there; moderators get "Lower" on each entry and "Lower all", like
  Zoom's host controls. Lowering someone else's hand sends a signaling `control` message (`commonsLowerHand`, all or
  the listed Nextcloud session ids); the HPB relays `control` only from sessions allowed to control the call, and
  the receiver also checks the sender is a moderator. The receiver lowers its own hand through the normal path, so
  everyone's queue updates from its broadcast. Talk's mobile apps do not know the request, so a hand raised from
  the app stays up until that person lowers it. Upstream's auto-lower after speaking is unchanged.
- Files: `src/utils/webrtc/simplewebrtc/simplewebrtc.js`, `src/utils/webrtc/models/LocalCallParticipantModel.js`,
  `src/components/CallView/CallView.vue`. Overlay: `src/components/CommonsHandQueue.vue` and `src/utils/handQueue.js`
  (new), `src/components/ChatParticipantsDrawer.vue`. PHP: no. Overlaps: 0041 (LocalCallParticipantModel
  listeners), 0071-0083 (sidebar drawer).
- Tests: `tests/hand-queue.test.mjs`.
- Verify by hand: three people in a call raise hands in turn: the panel shows 1, 2, 3 in that order on every
  screen. A non-moderator sees "Lower" only on their own entry. A moderator's "Lower" on entry 2 removes it
  everywhere and that person sees "A moderator lowered your hand"; "Lower all" clears the panel.

### 0088-returning-guest-keeps-name.patch
- What: a returning guest is not asked for their name again. The name prompt (0037) opens whenever the browser
  has no name for the guest, and the browser only knew it from its own storage, which phones lose; after 0085
  brought the same guest back, they were still asked their name (seen in the 2026-12-10 post-deploy check). The join
  response now carries `commonsGuestDisplayName`, the guest attendee's saved name (anonymous guests only), and right
  after either join path sets the current participant, a guest with no name in this browser takes that name. With
  no saved name, the name this browser remembers is used and sent to the server. With neither, the prompt opens as
  before. Any error leaves upstream behaviour (the prompt).
- Files: `lib/Controller/RoomController.php` (`joinRoom`), `src/stores/guestName.ts`, `src/store/participantsStore.js`,
  `src/utils/signaling.js`. Overlay: `src/utils/guestNameRestore.js` (new). PHP: yes. Overlaps: 0085 (same
  `joinRoom` return), 0037 (name prompt).
- Tests: `tests/returning-guest-name.test.mjs`.
- Verify by hand: join a public room as a guest with a name, clear site data except the `commons_guest_<token>`
  cookie, reload: no name prompt, same entry, same name.

### 0089-captions-saved-notice.patch
- What: tells people in a call that live captions are saved as a transcript (the captions service now writes
  every sentence it shows into a transcript in Admin/Meeting Recordings; `docs/infra/live-whisper/README.md`,
  "Saved caption transcripts"). A small pill at the top of the call view, "Live captions are on: what is said is
  saved as a transcript", shows for a viewer with captions on and for everyone while the captions service (an
  internal signaling client) is in the call. The recording server is also an internal client, so while a
  recording is starting or running an internal client alone does not show it; Talk's own recording notice covers
  that call. The captions button reads "Enable live transcription (generated by AI, saved as a transcript)".
  Not shown in the recording server's own view.
- Files: `src/components/CallView/CallView.vue`, `src/components/CallView/BottomBar.vue`. Overlay:
  `src/utils/captionsSavedNotice.js` (new). PHP: no. Overlaps: 0041 (internal clients), 0087 (CallView imports).
- Tests: `tests/captions-saved-notice.test.mjs`.
- Verify by hand: in a test room, one person turns captions on: both people see the pill; the person without
  captions sees it too. Turn captions off: the pill goes once the service leaves (about a minute).

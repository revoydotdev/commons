// 0064-screening-backend.patch: the real overlay module (src/utils/screeningBackend.js), the real PHP
// signing/permission code (tests/php/screening-backend.php; skips without php/docker unless CI or
// COMMONS_REQUIRE_PHP is set), cross-checked against node:crypto so the Go service can match it, and
// static checks that the patch wires each piece where it has to act.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SERVICE_UID, ERROR_TEXT, GOVERNOR, LIVE_STATES, countdownText, createScreenLayerGovernor, errorText,
  forgetSession, formatClock, formatEta, hasScreeningPublisherScreen, initialScreenLayer, isActiveScreening,
  isScreeningPublisherScreenPeer, isScreeningPublisherUid, levelAt, meterFraction, noteSessionUser, progressPercent,
  screeningServiceUid, screenStatsDelta, setScreeningServiceUid, snapSeek,
} from '../overlay/src/utils/screeningBackend.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(root, 'patches/0064-screening-backend.patch'), 'utf8')
const hmac = (secret, data) => createHmac('sha256', secret).update(data).digest('hex')

// --- who is the screening publisher ------------------------------------------------------------
test('the service uid defaults to commons-screening and follows the room payload', () => {
  setScreeningServiceUid(undefined)
  assert.equal(screeningServiceUid(), DEFAULT_SERVICE_UID)
  assert.equal(isScreeningPublisherUid('commons-screening'), true)
  setScreeningServiceUid('film-bot')
  assert.equal(isScreeningPublisherUid('commons-screening'), false)
  assert.equal(isScreeningPublisherUid('film-bot'), true)
  setScreeningServiceUid('')
  assert.equal(screeningServiceUid(), DEFAULT_SERVICE_UID)
  for (const v of [null, undefined, '', 42]) {
    assert.equal(isScreeningPublisherUid(v), false)
  }
})

test('a screen peer is the publisher only if its session belongs to the service account', () => {
  setScreeningServiceUid('commons-screening')
  noteSessionUser('s-film', 'commons-screening')
  noteSessionUser('s-human', 'slrevoy')
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-film', type: 'screen' }), true)
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-film', type: 'video' }), false, 'its camera peer is not the film')
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-film', type: 'screen', sharemyscreen: true }), false, 'our own share')
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-human', type: 'screen' }), false)
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-unknown', type: 'screen' }), false)
  assert.equal(isScreeningPublisherScreenPeer(null), false)
  noteSessionUser('s-film', null)
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-film', type: 'screen' }), false, 'guest/unknown clears')
  noteSessionUser('s-film', 'commons-screening')
  forgetSession('s-film')
  assert.equal(isScreeningPublisherScreenPeer({ id: 's-film', type: 'screen' }), false)
})

test('hasScreeningPublisherScreen needs both the uid and a live screen', () => {
  setScreeningServiceUid('commons-screening')
  assert.equal(hasScreeningPublisherScreen([{ attributes: { userId: 'commons-screening', screen: {} } }]), true)
  assert.equal(hasScreeningPublisherScreen([{ attributes: { userId: 'commons-screening', screen: null } }]), false)
  assert.equal(hasScreeningPublisherScreen([{ attributes: { userId: 'slrevoy', screen: {} } }]), false)
  assert.equal(hasScreeningPublisherScreen(undefined), false)
})

// --- receive-side layer governor ---------------------------------------------------------------
const clean = { lost: 0, received: 500, dropped: 0, decoded: 60, freezes: 0, width: 1920 }

test('the start layer is 2, or 1 on a phone-sized viewport', () => {
  assert.equal(initialScreenLayer(1920), 2)
  assert.equal(initialScreenLayer(900), 2)
  assert.equal(initialScreenLayer(899), 1)
  assert.equal(initialScreenLayer(390), 1)
  assert.equal(initialScreenLayer(0), 2)
  assert.equal(initialScreenLayer(NaN), 2)
})

test('governor: sustained loss over 4 s steps down one layer, then settles', () => {
  const g = createScreenLayerGovernor({ startLayer: 2, maxLayer: 2, now: 0 })
  const lossy = { ...clean, lost: 30, received: 470 }
  assert.equal(g.ingest(lossy, 2000), null, 'one lossy sample is not enough')
  assert.deepEqual(g.ingest(lossy, 4000), { layer: 1, reason: 'loss' })
  assert.equal(g.layer, 1)
  // settle: the next samples are ignored while Janus waits for a keyframe
  for (let i = 0; i < GOVERNOR.settleSamples; i++) {
    assert.equal(g.ingest(lossy, 6000 + i * 2000), null)
  }
  assert.equal(g.ingest(lossy, 10000), null, 'window restarted after settle')
  assert.deepEqual(g.ingest(lossy, 12000), { layer: 0, reason: 'loss' })
})

test('governor: loss at or under 4% is not trouble', () => {
  const g = createScreenLayerGovernor({ startLayer: 2, now: 0 })
  const edge = { ...clean, lost: 20, received: 480 } // exactly 4%
  assert.equal(g.ingest(edge, 2000), null)
  assert.equal(g.ingest(edge, 4000), null)
  assert.equal(g.layer, 2)
})

test('governor: a freeze steps down at once; dropped frames over 5% over the window too', () => {
  const g = createScreenLayerGovernor({ startLayer: 2, now: 0 })
  assert.deepEqual(g.ingest({ ...clean, freezes: 1 }, 2000), { layer: 1, reason: 'freeze' })
  const d = createScreenLayerGovernor({ startLayer: 2, now: 0 })
  const dropping = { ...clean, dropped: 6, decoded: 54 }
  assert.equal(d.ingest(dropping, 2000), null)
  assert.deepEqual(d.ingest(dropping, 4000), { layer: 1, reason: 'dropped-frames' })
})

test('governor: steps up after 20 s clean, never above maxLayer, never below 0', () => {
  const g = createScreenLayerGovernor({ startLayer: 0, maxLayer: 2, now: 0 })
  let t = 0
  const changes = []
  for (let i = 0; i < 40; i++) {
    t += 2000
    const c = g.ingest(clean, t)
    if (c) changes.push([t, c.layer, c.reason])
  }
  // after a switch the settle samples restart the clean clock: 20 s, then 2 settle samples + 20 s
  assert.deepEqual(changes, [[20000, 1, 'clean'], [44000, 2, 'clean']])
  const capped = createScreenLayerGovernor({ startLayer: 2, maxLayer: 1, now: 0 })
  assert.equal(capped.layer, 1, 'start is clamped to maxLayer')
  for (let t2 = 2000; t2 <= 60000; t2 += 2000) assert.equal(capped.ingest(clean, t2), null)
  const floor = createScreenLayerGovernor({ startLayer: 0, now: 0 })
  assert.equal(floor.ingest({ ...clean, freezes: 2 }, 2000), null, 'already at the bottom')
  assert.equal(floor.layer, 0)
})

test('governor: trouble resets the clean clock; null samples are ignored', () => {
  const g = createScreenLayerGovernor({ startLayer: 1, maxLayer: 2, now: 0 })
  assert.equal(g.ingest(null, 2000), null)
  assert.equal(g.ingest(clean, 18000), null)
  assert.deepEqual(g.ingest({ ...clean, freezes: 1 }, 19000), { layer: 0, reason: 'freeze' })
  // after settle, the clean clock restarted
  g.ingest(clean, 21000); g.ingest(clean, 23000)
  assert.equal(g.ingest(clean, 30000), null)
  assert.deepEqual(g.ingest(clean, 43000), { layer: 1, reason: 'clean' })
})

test('screenStatsDelta: video inbound-rtp deltas, counter resets count as zero', () => {
  const mem = new Map()
  const report = (lost, recv, dropped, decoded, freezes) => new Map([
    ['a', { id: 'a', type: 'inbound-rtp', kind: 'audio', packetsLost: 99, packetsReceived: 99 }],
    ['v', { id: 'v', type: 'inbound-rtp', kind: 'video', packetsLost: lost, packetsReceived: recv, framesDropped: dropped, framesDecoded: decoded, freezeCount: freezes, frameWidth: 1280 }],
  ])
  assert.deepEqual(screenStatsDelta(report(0, 100, 0, 30, 0), mem), { lost: 0, received: 0, dropped: 0, decoded: 0, freezes: 0, width: 1280 })
  assert.deepEqual(screenStatsDelta(report(5, 300, 2, 90, 1), mem), { lost: 5, received: 200, dropped: 2, decoded: 60, freezes: 1, width: 1280 })
  assert.deepEqual(screenStatsDelta(report(0, 10, 0, 5, 0), mem), { lost: 0, received: 0, dropped: 0, decoded: 0, freezes: 0, width: 1280 })
  assert.equal(screenStatsDelta(new Map([['a', { id: 'a', type: 'inbound-rtp', kind: 'audio' }]]), new Map()), null)
  assert.equal(screenStatsDelta(undefined, new Map()), null)
})

// --- dialog helpers ----------------------------------------------------------------------------
test('progress and ETA are in plain words', () => {
  assert.equal(progressPercent(0.4567), 45)
  assert.equal(progressPercent(1.2), 100)
  assert.equal(progressPercent(-1), 0)
  assert.equal(progressPercent(null), 0)
  assert.equal(formatEta(null), 'Working out how long this takes…')
  assert.equal(formatEta(-1), 'Working out how long this takes…')
  assert.equal(formatEta(0), 'Less than a minute left')
  assert.equal(formatEta(59), 'Less than a minute left')
  assert.equal(formatEta(60), 'About 1 minute left')
  assert.equal(formatEta(14 * 60 + 20), 'About 14 minutes left')
  assert.equal(formatEta(3600), 'About 1 hour left')
  assert.equal(formatEta(3900), 'About 1 hour 5 min left')
  assert.equal(formatEta(2 * 3600 + 600), 'About 2 hours 10 min left')
})

test('clock formatting', () => {
  assert.equal(formatClock(0), '0:00')
  assert.equal(formatClock(65.9), '1:05')
  assert.equal(formatClock(3725), '1:02:05')
  assert.equal(formatClock(null), '0:00')
  assert.equal(formatClock(-3), '0:00')
})

test('seek snaps to the keyframe step at or before the target, never onto the end', () => {
  assert.equal(snapSeek(17.9, 2, 100), 16)
  assert.equal(snapSeek(18, 2, 100), 18)
  assert.equal(snapSeek(-5, 2, 100), 0)
  assert.equal(snapSeek(100, 2, 100), 98)
  assert.equal(snapSeek(250, 2, 101), 100)
  assert.equal(snapSeek(7.3, 0, 100), 7.3, 'no step: as given')
  assert.equal(snapSeek(0.6 * 3, 0.6, 10), 1.8, 'float steps do not drift a step down')
  assert.equal(snapSeek(NaN, 2, 100), 0)
})

test('level meter maps dBFS linearly from -60 to 0 and follows levelsAhead in 100 ms steps', () => {
  assert.equal(meterFraction(0), 1)
  assert.equal(meterFraction(-60), 0)
  assert.equal(meterFraction(-90), 0)
  assert.equal(meterFraction(3), 1)
  assert.equal(meterFraction(-30), 0.5)
  assert.equal(meterFraction(null), 0)
  const ahead = [[-60, -60], [-30, -15], [0, -6]]
  assert.deepEqual(levelAt(ahead, 0), { left: 0, right: 0 })
  assert.deepEqual(levelAt(ahead, 150), { left: 0.5, right: 0.75 })
  assert.deepEqual(levelAt(ahead, 5000), { left: 1, right: 0.9 }, 'holds the last entry')
  assert.deepEqual(levelAt([], 100), { left: 0, right: 0 })
  assert.deepEqual(levelAt(null, 100), { left: 0, right: 0 })
})

test('errors and states read as plain language', () => {
  for (const code of ['unsupported_file', 'encode_failed', 'no_active_call', 'publisher_lost']) {
    assert.ok(ERROR_TEXT[code], code)
    assert.doesNotMatch(errorText({ code }), /_/, 'no error codes shown to people')
  }
  assert.equal(errorText({ code: 'mystery', message: 'Disk full' }), 'Disk full')
  assert.equal(errorText({ code: 'mystery' }), 'Something went wrong. Try again.')
  assert.equal(errorText(null), '')
  assert.deepEqual([...LIVE_STATES], ['countdown', 'playing', 'paused', 'reconnecting'])
  for (const s of ['joining', 'ready', 'countdown', 'playing', 'paused', 'reconnecting']) assert.equal(isActiveScreening(s), true, s)
  for (const s of ['ended', 'stopped', 'error', undefined]) assert.equal(isActiveScreening(s), false, String(s))
  assert.equal(countdownText(5), 'Starting in 5…')
  assert.equal(countdownText(4.2), 'Starting in 5…')
  assert.equal(countdownText(0), 'Starting…')
})

// --- wiring in the patch -----------------------------------------------------------------------
const filesIn = [...patch.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]).sort()
const hunk = (path) => {
  const start = patch.indexOf(`+++ b/${path}`)
  const end = patch.indexOf('\ndiff --git', start)
  return patch.slice(start, end === -1 ? undefined : end)
}

test('the patch touches exactly the expected files, and no overlay file', () => {
  assert.deepEqual(filesIn, [
    'lib/Service/RoomFormatter.php',
    'src/components/CallView/CallView.vue',
    'src/components/CallView/shared/ScreenShare.vue',
    'src/components/TopBar/TopBar.vue',
    'src/components/TopBar/TopBarMediaControls.vue',
    'src/components/TopBar/TopBarMenu.vue',
    'src/utils/webrtc/simplewebrtc/peer.js',
    'src/utils/webrtc/webrtc.js',
  ])
  for (const f of ['lib/Controller/CommonsScreeningController.php', 'lib/Commons/ScreeningBackend.php',
    'lib/Commons/ScreeningStreamResponse.php', 'src/utils/screeningBackend.js', 'src/services/screeningBackendService.js',
    'src/components/CommonsScreening/ScreeningDialog.vue', 'src/components/CommonsScreening/LevelMeter.vue']) {
    assert.ok(existsSync(join(root, 'overlay', f)), f)
  }
})

test('server: commonsScreeningBackend defaults off and is set right after commonsScreening', () => {
  const h = hunk('lib/Service/RoomFormatter.php')
  assert.match(h, /\+\t\t\t'commonsScreeningBackend' => \['enabled' => false, 'serviceUid' => ScreeningBackend::DEFAULT_UID, 'canStart' => false\],/)
  assert.match(h, /\$roomData\['commonsScreening'\] = ScreeningRooms::isScreening\(\$room\);\n\+.*\n\+\t\t\$roomData\['commonsScreeningBackend'\] = ScreeningBackend::payloadFor\(\$room, \$currentParticipant\);/)
})

test('viewer wiring: session registry, stereo answer, screening flag, layer governor on the screen peer only', () => {
  const rtc = hunk('src/utils/webrtc/webrtc.js')
  assert.match(rtc, /\+\t\tnoteSessionUser\(sessionId, userId\)/)
  assert.match(rtc, /\+\t\tforgetSession\(sessionId\)/)
  assert.match(hunk('src/utils/webrtc/simplewebrtc/peer.js'), /\+.*opusMungeFor\(this, 'answer', isScreeningRoom\(\) \|\| isScreeningPublisherScreenPeer\(this\)\)/)
  const view = hunk('src/components/CallView/CallView.vue')
  assert.match(view, /isScreeningConversation\(this\.\$store\.getters\.conversation\(this\.token\)\) \|\| this\.commonsBackendScreenActive/)
  assert.match(view, /setScreeningServiceUid\(value\)/)
  assert.match(view, /model\.get\('screenPeer'\)/)
  assert.match(view, /peer\?\.selectSimulcastStream\?\.\(layer, SIMULCAST\.HIGH\)/)
  assert.match(view, /this\._commonsSyncScreenGovernors\(\[\]\)/, 'stopped on unmount')
  // 0031/0045 still sample only camera peers.
  assert.doesNotMatch(view, /^[-+].*getPeerConnections/m)
  assert.doesNotMatch(view, /^-.*commonsStartReceiveGovernor|^-.*adjustSimulcastQuality\(\) \{/m)
  const share = hunk('src/components/CallView/shared/ScreenShare.vue')
  assert.match(share, /return t\('spreed', 'Screening'\)/)
  assert.match(share, /webkitEnterFullscreen/)
  assert.match(share, /requestFullscreen/)
})

test('no screen subscription for captions, and the mic warning stays local-only', () => {
  assert.doesNotMatch(patch, /requestOffer\([^)]*'screen'/)
  assert.doesNotMatch(patch, /^[-+].*(micDuplicationRisk|_commonsWarnScreeningShare)/m, '0046 sharer warnings untouched')
})

test('admin entry point: menu action gated on canStart, dialog mounted from both menus', () => {
  const menu = hunk('src/components/TopBar/TopBarMenu.vue')
  assert.match(menu, /this\.isInCall && this\.conversation\.commonsScreeningBackend\?\.canStart === true/)
  assert.match(menu, /\$emit\('openCommonsScreening'\)/)
  assert.match(menu, /t\('spreed', 'Screen a film'\)/)
  const bar = hunk('src/components/TopBar/TopBar.vue')
  assert.equal((bar.match(/^\+\t+@openCommonsScreening="showCommonsScreening = true"/gm) || []).length, 2)
  assert.match(bar, /<CommonsScreeningDialog/)
})

test('screen-share button: in screening rooms admins choose their screen or a film', () => {
  const mc = hunk('src/components/TopBar/TopBarMediaControls.vue')
  assert.match(mc, /v-else-if="canScreenFilm"/)
  assert.match(mc, /this\.isInCall && this\.conversation\.commonsScreeningBackend\?\.canStart === true/)
  assert.match(mc, /@click="toggleScreenSharingMenu">[\s\S]*t\('spreed', 'Share your screen'\)/)
  assert.match(mc, /@click="showCommonsScreening = true">[\s\S]*t\('spreed', 'Screen a film'\)/)
  assert.match(mc, /<CommonsScreeningDialog\n\+\t+v-if="showCommonsScreening"/)
  assert.match(mc, /^\+\t\t<NcButton$|^ \t\t<NcButton$/m, 'the plain button stays for everyone else')
})

test('the dialog uses the file picker with video mimetypes and the polling cadence', () => {
  const dialog = readFileSync(join(root, 'overlay/src/components/CommonsScreening/ScreeningDialog.vue'), 'utf8')
  assert.match(dialog, /getFilePickerBuilder\(/)
  assert.match(dialog, /setMimeTypeFilter\(VIDEO_MIMES\)/)
  assert.match(dialog, /setInterval\(this\.pollMedia, 2000\)/)
  assert.match(dialog, /setInterval\(this\.pollScreening, 1000\)/)
  assert.match(dialog, /listScreenings\(this\.token\)/, 'reattaches after reload')
})

// --- PHP: signing, HMAC headers, permissions ---------------------------------------------------
const required = Boolean(process.env.CI || process.env.COMMONS_REQUIRE_PHP)
function runHarness() {
  const args = ['tests/php/screening-backend.php']
  let result = spawnSync('php', args, { cwd: root, encoding: 'utf8' })
  if (result.error) {
    result = spawnSync('docker', ['run', '--rm', '--network', 'none', '-v', `${root}:/app:ro`, '-w', '/app',
      'php:8.3-cli-alpine', 'php', ...args], { encoding: 'utf8' })
  }
  if (result.error) return { missing: result.error.message }
  if (result.status !== 0) throw new Error(result.stderr || `PHP harness exited ${result.status}`)
  return { data: JSON.parse(result.stdout) }
}
const run = runHarness()
const phpOptions = { skip: run.missing && !required ? `no php or docker: ${run.missing}` : false }
const d = run.data

test('PHP: the source URL signature is HMAC-SHA256(secret, "fileId|uid|exp") with a 6 h expiry', phpOptions, () => {
  assert.equal(d.ttl, 6 * 3600)
  assert.equal(d.signed.exp, d.now + 6 * 3600)
  assert.equal(d.signed.sig, hmac(d.secret, `4711|slrevoy|${d.signed.exp}`))
  assert.deepEqual(Object.keys(d.signed).sort(), ['exp', 'fileId', 'sig', 'uid'])
})

test('PHP: verify accepts only the exact, unexpired triple', phpOptions, () => {
  assert.deepEqual(d.verify, {
    valid: true, upperCaseSig: true, atExpiry: true, expired: false, otherFile: false, otherUser: false,
    extendedExp: false, otherSecret: false, emptySig: false, emptySecret: false,
  })
})

test('PHP: request headers are random (64 hex) + HMAC-SHA256(secret, random + body)', phpOptions, () => {
  assert.deepEqual(d.headers.names, ['X-Commons-Screening-Random', 'X-Commons-Screening-Checksum'])
  const r = 'ab'.repeat(32)
  assert.equal(d.headers.fixed.checksum, hmac(d.secret, r + '{"mediaId":"m1"}'))
  assert.equal(d.headers.emptyBody.checksum, hmac(d.secret, r))
  assert.match(d.headers.generated.random, /^[0-9a-f]{64}$/)
  assert.notEqual(d.headers.generated.random, d.headers.generated2.random)
  assert.equal(d.headers.generated.checksum, hmac(d.secret, d.headers.generated.random + 'x'))
})

test('PHP: only logged-in moderators or admins, only in listed group and public rooms', phpOptions, () => {
  for (const [loggedIn, type, listed, mod, admin, reason] of d.deny) {
    let want
    if (!loggedIn) want = 'not_allowed'
    else if (type !== 2 && type !== 3) want = 'unsupported_room'
    else if (!listed) want = 'not_screening_room'
    else want = mod || admin ? null : 'not_allowed'
    assert.equal(reason, want, JSON.stringify([loggedIn, type, listed, mod, admin]))
  }
})

test('PHP: Range parsing, error mapping, URL and id validation', phpOptions, () => {
  assert.deepEqual(Object.fromEntries(d.ranges.map(([h, r]) => [String(h), r])), {
    null: null, '': null, 'bytes=0-99': [0, 99], 'bytes=100-': [100, 999], 'bytes=-50': [950, 999],
    'bytes=900-2000': [900, 999], 'bytes=1000-': [-1, -1], 'bytes=-0': [-1, -1], 'bytes=50-10': [-1, -1],
    'bytes=0-1,5-6': null, 'items=0-1': null, 'bytes=abc': null,
  })
  assert.equal(d.serviceError.unreachable.code, 'backend_unreachable')
  assert.deepEqual(d.serviceError.withError, { code: 'busy', message: 'Already playing' })
  assert.equal(d.serviceError.garbage.code, 'backend_error')
  assert.deepEqual(d.codes, {
    not_allowed: 403, unsupported_room: 403, not_screening_room: 403, service_account_not_allowed: 403, not_found: 404, file_not_found: 404,
    no_active_call: 409, busy: 409, not_configured: 503, service_account_missing: 503, backend_unreachable: 502,
    backend_error: 502, invalid_action: 400, whatever: 400,
  })
  assert.deepEqual(Object.fromEntries(d.urls), {
    'http://127.0.0.1:8787/': 'http://127.0.0.1:8787', 'https://screening.example/': 'https://screening.example',
    'http://127.0.0.1:8787': 'http://127.0.0.1:8787', 'ftp://x': '', '': '', 'not a url': '',
    '  http://127.0.0.1:8787//  ': 'http://127.0.0.1:8787',
  })
  assert.deepEqual(d.ids.map(([, ok]) => ok), [true, true, false, false, false, false, false])
  assert.deepEqual(d.actions, ['start', 'pause', 'resume', 'seek', 'stop'])
  assert.equal(d.defaultUid, DEFAULT_SERVICE_UID)
})

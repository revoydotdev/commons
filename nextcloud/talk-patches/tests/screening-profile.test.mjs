// 0046-screening-profile.patch: the real overlay module (src/utils/screeningProfile.js), the real PHP
// parser (tests/php/screening-rooms.php; skips without php/docker unless CI or COMMONS_REQUIRE_PHP is set),
// and static checks that the patch wires each piece where it has to act.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SCREENING, applyScreenSenderParameters, applyScreenTrackHints, cameraLayersDuringScreening,
  cappedSentCameraQuality, displayMediaOptions, isScreeningConversation, isScreeningRoom,
  micDuplicationRisk, mungeOpusFmtp, onScreeningChange, opusMungeFor, screenSenderParameters,
  screenVideoMaxBitrate, setAdvertisedScreenBitrate, setScreeningRoom,
} from '../overlay/src/utils/screeningProfile.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(root, 'patches/0046-screening-profile.patch'), 'utf8')
const SIMULCAST = { LOW: 0, MEDIUM: 1, HIGH: 2 }
const QUALITY = { THUMBNAIL: 0, VERY_LOW: 1, LOW: 2, MEDIUM: 3, HIGH: 4 }

// --- room flag ---------------------------------------------------------------------------------
test('only an explicit commonsScreening === true is a screening room', () => {
  assert.equal(isScreeningConversation({ commonsScreening: true }), true)
  for (const c of [{ commonsScreening: false }, { commonsScreening: 'true' }, {}, null, undefined]) {
    assert.equal(isScreeningConversation(c), false)
  }
})

test('setScreeningRoom notifies listeners only on a change', () => {
  const seen = []
  const off = onScreeningChange((on) => seen.push(on))
  setScreeningRoom('bvgchhmf', true)
  setScreeningRoom('bvgchhmf', true)
  assert.equal(isScreeningRoom(), true)
  setScreeningRoom('kukhd5h7', false)
  off()
  setScreeningRoom('bvgchhmf', true)
  assert.deepEqual(seen, [true, false])
  setScreeningRoom(null, false)
})

// --- sender: capture ---------------------------------------------------------------------------
const upstream = { video: true, audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false } }

test('outside screening rooms the getDisplayMedia options are untouched', () => {
  assert.equal(displayMediaOptions(upstream, false), upstream)
})

test('screening asks for 1080p30 and stereo audio with only ideal/max constraints', () => {
  const o = displayMediaOptions(upstream, true)
  assert.deepEqual(o.video, { width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 }, frameRate: { ideal: 30, max: 30 } })
  assert.equal(o.audio.echoCancellation, false)
  assert.equal(o.audio.noiseSuppression, false)
  assert.equal(o.audio.autoGainControl, false)
  assert.deepEqual(o.audio.channelCount, { ideal: 2 })
  assert.equal(o.systemAudio, 'include')
  assert.equal(o.selfBrowserSurface, 'exclude')
  // getDisplayMedia throws a TypeError on min/exact anywhere
  assert.doesNotMatch(JSON.stringify(o), /"(min|exact)"/)
  assert.equal(upstream.video, true, 'input not mutated')
})

test('content hints: video motion, audio music, only in screening rooms', () => {
  const v = { contentHint: '' }
  const a = { contentHint: '' }
  const stream = { getVideoTracks: () => [v], getAudioTracks: () => [a] }
  assert.deepEqual(applyScreenTrackHints(stream, false), { video: null, audio: null })
  assert.equal(v.contentHint, '')
  assert.deepEqual(applyScreenTrackHints(stream, true), { video: 'motion', audio: 'music' })
  assert.equal(v.contentHint, 'motion')
  assert.equal(a.contentHint, 'music')
})

// --- sender: bitrate ---------------------------------------------------------------------------
test('screen video cap follows the advertised HPB cap within floor and ceiling', () => {
  assert.equal(screenVideoMaxBitrate(0), 6000000)
  assert.equal(screenVideoMaxBitrate(6291456), 6291456)
  assert.equal(screenVideoMaxBitrate(10485760), 10485760)
  assert.equal(screenVideoMaxBitrate(50000000), SCREENING.videoMaxBitrateCeiling)
  assert.equal(screenVideoMaxBitrate(500000), SCREENING.videoMaxBitrateFloor)
  setAdvertisedScreenBitrate(6291456)
  assert.equal(screenVideoMaxBitrate(), 6291456)
  setAdvertisedScreenBitrate(undefined)
  assert.equal(screenVideoMaxBitrate(), 6000000)
  setAdvertisedScreenBitrate('nonsense')
  assert.equal(screenVideoMaxBitrate(), 6000000)
})

test('sender parameters: video gets the cap, 30 fps and high priority; audio 128 kbit/s', () => {
  const params = { transactionId: 't', encodings: [{ active: true }] }
  const video = screenSenderParameters(params, 'video', 6291456)
  assert.deepEqual(video.encodings[0], { active: true, maxBitrate: 6291456, maxFramerate: 30, priority: 'high', networkPriority: 'high' })
  assert.equal(video.transactionId, 't')
  assert.deepEqual(params.encodings[0], { active: true }, 'input not mutated')
  const audio = screenSenderParameters(params, 'audio', 6291456)
  assert.equal(audio.encodings[0].maxBitrate, 128000)
  assert.equal(audio.encodings[0].maxFramerate, undefined)
  assert.equal(screenSenderParameters({ encodings: [] }, 'video', 1), null)
  assert.equal(screenSenderParameters({}, 'video', 1), null)
})

test('applyScreenSenderParameters sets both senders and tolerates a refused degradationPreference', async () => {
  const calls = []
  const sender = (kind, refuseDegradation) => {
    let p = { transactionId: kind, encodings: [{}] }
    return {
      track: { kind },
      getParameters: () => structuredClone(p),
      setParameters: async (next) => {
        if (refuseDegradation && next.degradationPreference) throw new TypeError('no')
        calls.push([kind, next])
        p = next
      },
    }
  }
  const pc = { getSenders: () => [sender('video', true), sender('audio'), { track: null }] }
  const kinds = await applyScreenSenderParameters(pc, 6291456)
  assert.deepEqual(kinds, ['video', 'audio'])
  assert.equal(calls[0][1].encodings[0].maxBitrate, 6291456)
  assert.equal(calls.filter(([k]) => k === 'video').length, 1, 'refused degradation keeps the bitrate')
})

test('a sender that rejects setParameters does not stop the others', async () => {
  const bad = { track: { kind: 'video' }, getParameters: () => ({ encodings: [{}] }), setParameters: async () => { throw new Error('x') } }
  const set = []
  const good = { track: { kind: 'audio' }, getParameters: () => ({ encodings: [{}] }), setParameters: async (p) => set.push(p) }
  const origWarn = console.warn
  console.warn = () => {}
  try {
    assert.deepEqual(await applyScreenSenderParameters({ getSenders: () => [bad, good] }, 1), ['audio'])
  } finally {
    console.warn = origWarn
  }
})

// --- SDP ---------------------------------------------------------------------------------------
const sdp = [
  'v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111 63 9', 'a=rtpmap:111 opus/48000/2', 'a=rtcp-fb:111 transport-cc',
  'a=fmtp:111 minptime=10;useinbandfec=1', 'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:9 G722/8000',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=rtpmap:96 VP8/90000', '',
].join('\r\n')

test('Opus fmtp gets stereo and bitrate; RED, G722 and video untouched; idempotent', () => {
  const out = mungeOpusFmtp(sdp, { stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: 128000 })
  assert.match(out, /\r\na=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000\r\n/)
  assert.match(out, /\r\na=fmtp:63 111\/111\r\n/)
  assert.equal(out.replace(/a=fmtp:111 .*\r\n/, ''), sdp.replace(/a=fmtp:111 .*\r\n/, ''))
  assert.equal(mungeOpusFmtp(out, { stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: 128000 }), out)
  assert.ok(out.endsWith('\r\n'))
})

test('an existing value is overridden, and Opus without fmtp gets one', () => {
  const s = 'm=audio 9 X 111\na=rtpmap:111 opus/48000/2\na=fmtp:111 stereo=0\n'
  assert.match(mungeOpusFmtp(s, { stereo: 1 }), /a=fmtp:111 stereo=1\n/)
  const noFmtp = 'm=audio 9 X 111\na=rtpmap:111 opus/48000/2\n'
  assert.equal(mungeOpusFmtp(noFmtp, { stereo: 1 }), 'm=audio 9 X 111\na=rtpmap:111 opus/48000/2\na=fmtp:111 stereo=1\n')
  assert.equal(mungeOpusFmtp('v=0\r\n', { stereo: 1 }), 'v=0\r\n', 'no Opus, no change')
})

test('which peers are munged: screen publisher offer/answer, screen viewer answer, nothing else', () => {
  const pub = { type: 'screen', sharemyscreen: true }
  const viewer = { type: 'screen', sharemyscreen: false }
  const cam = { type: 'video', sharemyscreen: false }
  assert.deepEqual(opusMungeFor(pub, 'offer', true), { stereo: 1, 'sprop-stereo': 1 })
  assert.equal(opusMungeFor(pub, 'remoteAnswer', true).maxaveragebitrate, 128000)
  assert.equal(opusMungeFor(pub, 'answer', true), null)
  assert.deepEqual(opusMungeFor(viewer, 'answer', true), { stereo: 1 })
  assert.equal(opusMungeFor(viewer, 'offer', true), null)
  for (const step of ['offer', 'remoteAnswer', 'answer']) {
    assert.equal(opusMungeFor(cam, step, true), null, `camera ${step}`)
    assert.equal(opusMungeFor(pub, step, false), null, `not screening ${step}`)
    assert.equal(opusMungeFor(viewer, step, false), null)
  }
})

// --- cameras yield -----------------------------------------------------------------------------
test('received cameras: low layer at the middle frame rate during a screening share, governor otherwise', () => {
  const chosen = { spatial: SIMULCAST.HIGH, temporal: SIMULCAST.HIGH }
  assert.equal(cameraLayersDuringScreening(chosen, false, SIMULCAST), chosen)
  assert.deepEqual(cameraLayersDuringScreening(chosen, true, SIMULCAST), { spatial: SIMULCAST.LOW, temporal: SIMULCAST.MEDIUM })
  assert.deepEqual(cameraLayersDuringScreening({ spatial: SIMULCAST.LOW, temporal: SIMULCAST.LOW }, true, SIMULCAST), { spatial: SIMULCAST.LOW, temporal: SIMULCAST.LOW })
})

test('sent camera capped at LOW during a screening share, even while speaking', () => {
  assert.equal(cappedSentCameraQuality(QUALITY.HIGH, true, QUALITY.LOW), QUALITY.LOW)
  assert.equal(cappedSentCameraQuality(QUALITY.VERY_LOW, true, QUALITY.LOW), QUALITY.VERY_LOW)
  assert.equal(cappedSentCameraQuality(QUALITY.HIGH, false, QUALITY.LOW), QUALITY.HIGH)
})

test('mic duplication warning only for a screening share with sound and the mic on', () => {
  assert.equal(micDuplicationRisk({ screening: true, shareHasAudio: true, micEnabled: true }), true)
  assert.equal(micDuplicationRisk({ screening: true, shareHasAudio: true, micEnabled: false }), false)
  assert.equal(micDuplicationRisk({ screening: true, shareHasAudio: false, micEnabled: true }), false)
  assert.equal(micDuplicationRisk({ screening: false, shareHasAudio: true, micEnabled: true }), false)
})

// --- wiring in the patch -----------------------------------------------------------------------
const filesIn = [...patch.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]).sort()
const hunk = (path) => {
  const start = patch.indexOf(`+++ b/${path}`)
  const end = patch.indexOf('\ndiff --git', start)
  return patch.slice(start, end === -1 ? undefined : end)
}

test('the patch touches exactly the expected files', () => {
  assert.deepEqual(filesIn, [
    'lib/Service/RoomFormatter.php',
    'src/components/CallView/CallView.vue',
    'src/utils/signaling.js',
    'src/utils/webrtc/SentVideoQualityThrottler.js',
    'src/utils/webrtc/index.js',
    'src/utils/webrtc/simplewebrtc/getscreenmedia.js',
    'src/utils/webrtc/simplewebrtc/peer.js',
  ])
})

test('server: commonsScreening defaults false and is set after the lobby return, next to commonsEventRooms', () => {
  const h = hunk('lib/Service/RoomFormatter.php')
  assert.match(h, /\+\t\t\t'commonsScreening' => false,/)
  assert.match(h, /\$roomData\['commonsEventRooms'\] = EventRooms::payloadFor\(\$room\);\n\+.*\n\+\t\t\$roomData\['commonsScreening'\] = ScreeningRooms::isScreening\(\$room\);/)
})

test('client wiring: capture, SDP, sender, advertised cap, cameras, flag', () => {
  assert.match(hunk('src/utils/webrtc/simplewebrtc/getscreenmedia.js'), /\+\t\toptions = displayMediaOptions\(options, screening\)/)
  assert.match(hunk('src/utils/webrtc/simplewebrtc/getscreenmedia.js'), /\+\t\t\t\tapplyScreenTrackHints\(stream, screening\)/)
  const peer = hunk('src/utils/webrtc/simplewebrtc/peer.js')
  assert.match(peer, /opusMungeFor\(this, 'offer', isScreeningRoom\(\)\)/)
  assert.match(peer, /opusMungeFor\(this, 'answer', isScreeningRoom\(\)\)/)
  assert.match(peer, /opusMungeFor\(this, 'remoteAnswer', screening\)/)
  assert.match(peer, /applyScreenSenderParameters\(this\.pc, maxBitrate\)/)
  assert.match(hunk('src/utils/signaling.js'), /setAdvertisedScreenBitrate\(data\?\.room\?\.bandwidth\?\.maxscreenbitrate\)/)
  const view = hunk('src/components/CallView/CallView.vue')
  assert.match(view, /cameraLayersDuringScreening\(\{ spatial: commonsSpatialFor\(this\.commonsReceiveLevel, isMain, SIMULCAST\), temporal: SIMULCAST\.HIGH \}, this\.commonsScreeningShareActive, SIMULCAST\)/)
  assert.match(view, /setScreeningRoom\(this\.token, value\)/)
  assert.doesNotMatch(view, /^-.*startGovernor|^-.*commonsStartReceiveGovernor/m, '0045 governor wiring untouched')
  assert.match(hunk('src/utils/webrtc/index.js'), /setScreeningRoom\(token, isScreeningConversation\(store\.getters\.conversation\(token\)\)\)/)
  const thr = hunk('src/utils/webrtc/SentVideoQualityThrottler.js')
  assert.match(thr, /cappedSentCameraQuality\(this\._getQualityForState\(\), this\._isScreeningShareActive\(\), QUALITY\.LOW\)/)
  assert.equal((thr.match(/^\+.*'change:screen'/gm) || []).length, 4, 'screen listeners added and removed symmetrically')
})

test('the governor module itself is not changed by 0046', () => {
  assert.ok(!filesIn.includes('src/utils/webrtc/ReceivedVideoQualityGovernor.js'))
})

// --- PHP parser ---------------------------------------------------------------------------------
const required = Boolean(process.env.CI || process.env.COMMONS_REQUIRE_PHP)
function runHarness() {
  const args = ['tests/php/screening-rooms.php']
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

test('PHP: only a JSON list of tokens enables rooms', phpOptions, () => {
  const p = run.data.parse
  assert.deepEqual(p.valid, { bvgchhmf: true, '79xre285': true })
  for (const k of ['invalidJson', 'empty', 'null', 'object', 'scalar', 'emptyList']) {
    assert.deepEqual(p[k], [], k)
  }
  assert.deepEqual(p.badEntries, { '79xre285': true })
  assert.deepEqual(p.duplicates, { bvgchhmf: true })
  assert.deepEqual(run.data.contains, { listed: true, other: false, emptyConfig: false })
})

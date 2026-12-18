import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const GOV = 'src/utils/webrtc/ReceivedVideoQualityGovernor.js'
const SEND = 'src/utils/webrtc/firefoxSendProfile.js'
const NOTICE = 'src/utils/firefoxNotice.js'
const patch = (name) => readFileSync(join(root, 'patches', name), 'utf8')
const p0031 = patch('0031-adaptive-receive-quality.patch')
const p0045 = patch('0045-adaptive-quality-hardening.patch')
const p0047 = patch('0047-firefox-parity.patch')

// Body of a file a patch creates (all '+' lines of its section).
function newFileFrom(text, path) {
  const start = text.indexOf(`+++ b/${path}`)
  assert.ok(start >= 0, `${path} is in the patch`)
  const body = []
  for (const line of text.slice(start).split('\n').slice(1)) {
    if (line.startsWith('diff --git')) break
    if (line.startsWith('@@')) continue
    if (line.startsWith('+')) body.push(line.slice(1))
  }
  return body.join('\n') + '\n'
}

// Rebuild the governor as 0031 created it, apply 0045, then (optionally) 0047, and import the result.
// Two states of the same file: 'main' (0045 applied, what live Talk runs) and 'parity' (0047 applied too).
function loadGovernor(withParity) {
  const dir = mkdtempSync(join(tmpdir(), 'commons-gov47-'))
  mkdirSync(join(dir, dirname(GOV)), { recursive: true })
  writeFileSync(join(dir, GOV), newFileFrom(p0031, GOV))
  writeFileSync(join(dir, '0045.patch'), p0045)
  execFileSync('git', ['apply', `--include=${GOV}`, '0045.patch'], { cwd: dir })
  if (withParity) {
    writeFileSync(join(dir, '0047.patch'), p0047)
    execFileSync('git', ['apply', `--include=${GOV}`, '0047.patch'], { cwd: dir })
  }
  const modFile = join(dir, withParity ? 'gov47.mjs' : 'gov45.mjs')
  copyFileSync(join(dir, GOV), modFile)
  return import(modFile)
}

const main = await loadGovernor(false)
const parity = await loadGovernor(true)

function writeModule(name, path) {
  const dir = mkdtempSync(join(tmpdir(), 'commons-47-'))
  const file = join(dir, name)
  writeFileSync(file, newFileFrom(p0047, path))
  return import(file)
}
const send = await writeModule('send.mjs', SEND)
const notice = await writeModule('notice.mjs', NOTICE)

const MAX = { high: 900000, medium: 300000, low: 100000 }

// ---- Item 1: Firefox send profile and encodings -----------------------------------------------

test('Firefox desktop caps the top layer at 540p and 24 fps; Android at 360p and 15 fps', () => {
  assert.deepEqual(send.firefoxSendProfile(false), { topHeight: 540, maxFramerate: 24 })
  assert.deepEqual(send.firefoxSendProfile(true), { topHeight: 360, maxFramerate: 15 })
})

test('desktop 720p camera: 540p / 270p / 135p ladder, three rids, bitrates kept', () => {
  const enc = send.firefoxSimulcastEncodings({ isAndroid: false, sourceHeight: 720, maxBitrates: MAX })
  assert.deepEqual(enc.map((e) => e.rid), ['h', 'm', 'l'])
  assert.deepEqual(enc.map((e) => +(720 / e.scaleResolutionDownBy).toFixed(1)), [540, 270, 135])
  assert.deepEqual(enc.map((e) => e.maxBitrate), [900000, 300000, 100000])
  assert.ok(enc.every((e) => e.maxFramerate === 24 && e.active === true))
})

test('Android 720p camera: 360p / 180p / 90p at 15 fps', () => {
  const enc = send.firefoxSimulcastEncodings({ isAndroid: true, sourceHeight: 720, maxBitrates: MAX })
  assert.deepEqual(enc.map((e) => +(720 / e.scaleResolutionDownBy).toFixed(1)), [360, 180, 90])
  assert.ok(enc.every((e) => e.maxFramerate === 15))
})

test('a camera already below the cap is never upscaled; unknown height assumes 720p', () => {
  const small = send.firefoxSimulcastEncodings({ isAndroid: false, sourceHeight: 360, maxBitrates: MAX })
  assert.equal(small[0].scaleResolutionDownBy, 1)
  const unknown = send.firefoxSimulcastEncodings({ isAndroid: false, maxBitrates: MAX })
  assert.equal(unknown[0].scaleResolutionDownBy, 720 / 540)
})

test('Firefox simulcast video is added with addTransceiver and its encodings (no later count change)', () => {
  const plan = send.videoSendPlan({ browser: 'firefox', enableSimulcast: true, isVideo: true, isAndroid: false, sourceHeight: 720, maxBitrates: MAX })
  assert.equal(plan.method, 'addTransceiver')
  assert.equal(plan.init.direction, 'sendrecv')
  assert.equal(plan.init.sendEncodings.length, 3)
})

test('Firefox without simulcast, and audio on Firefox, stay on addTrack', () => {
  assert.equal(send.videoSendPlan({ browser: 'firefox', enableSimulcast: false, isVideo: true, maxBitrates: MAX }).method, 'addTrack')
  assert.equal(send.videoSendPlan({ browser: 'firefox', enableSimulcast: true, isVideo: false, maxBitrates: MAX }).method, 'addTrack')
})

test('Chromium, WebKit and any other engine always get plain addTrack (unchanged path)', () => {
  for (const browser of ['chrome', 'safari', 'edge', 'opera', undefined]) {
    for (const isAndroid of [false, true]) {
      assert.deepEqual(
        send.videoSendPlan({ browser, enableSimulcast: true, isVideo: true, isAndroid, sourceHeight: 720, maxBitrates: MAX }),
        { method: 'addTrack' },
        browser,
      )
    }
  }
})

test('screen-share peers never get the Firefox camera encodings', () => {
  assert.match(p0047, /\+\s*isVideo: track\.kind === 'video' && this\.type !== 'screen',/)
})

test('peer.js: the Chromium branch still ends in pc.addTrack(track, stream) and the offer sets no encodings for it', () => {
  // The added helper falls through to addTrack for every plan that is not addTransceiver.
  const hunk = p0047.slice(p0047.indexOf('+Peer.prototype._addSentTrack'))
  assert.match(hunk, /return this\.pc\.addTrack\(track, stream\)/)
  // Firefox's encoding count is never changed by setParameters any more.
  assert.doesNotMatch(p0047, /^\+\s*parameters\.encodings = \[/m)
  assert.match(p0047, /\.catch\(function\(error\) \{\s*\n\+\s*console\.warn\('\[Commons\] simulcast unavailable: setParameters failed'/)
})

// ---- Item 2: Firefox CPU proxy in the governor ------------------------------------------------

const inbound = (o) => ({ type: 'inbound-rtp', kind: 'video', id: 'v1', ...o })
const chromeOutbound = (t, cpu) => ({ type: 'outbound-rtp', kind: 'video', id: 'o1', timestamp: t, qualityLimitationDurations: { cpu, bandwidth: 0, none: 0, other: 0 }, framesEncoded: 100, framesPerSecond: 24, totalEncodeTime: 1, qualityLimitationReason: 'none' })
const firefoxOutbound = (id, t, encodeSec, framesEncoded, fps) => ({ type: 'outbound-rtp', kind: 'video', id, timestamp: t, totalEncodeTime: encodeSec, framesEncoded, framesPerSecond: fps })

test('Chromium inputs to the governor are unchanged: 0047 and 0045 give the same sample', () => {
  const reports = [[
    inbound({ timestamp: 0, packetsReceived: 100, packetsLost: 0, framesDecoded: 100, framesDropped: 0, totalDecodeTime: 1, totalFreezesDuration: 0, jitterBufferDelay: 10, jitterBufferEmittedCount: 100, framesReceived: 100 }),
    chromeOutbound(0, 0),
    { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.05 },
  ], [
    inbound({ timestamp: 4000, packetsReceived: 300, packetsLost: 4, framesDecoded: 260, framesDropped: 4, totalDecodeTime: 3, totalFreezesDuration: 0.1, jitterBufferDelay: 40, jitterBufferEmittedCount: 260, framesReceived: 270 }),
    chromeOutbound(4000, 0.8),
    { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.05 },
  ]]
  const memA = new Map()
  const memB = new Map()
  main.aggregateSample([reports[0]], memA)
  parity.aggregateSample([reports[0]], memB)
  const a = main.aggregateSample([reports[1]], memA)
  const b = parity.aggregateSample([reports[1]], memB)
  const { missing, ...rest } = b
  assert.deepEqual(rest, a)
  assert.equal(a.cpu, 0.8 / 4, 'CPU share from qualityLimitationDurations, unchanged')
  assert.deepEqual(missing, [], 'Chromium reports every field the readout checks')
})

test('Firefox outbound: encoder busy fraction, summed over layers, feeds the cpu signal', () => {
  const mem = new Map()
  parity.aggregateSample([[firefoxOutbound('h', 0, 0, 0, 24), firefoxOutbound('m', 0, 0, 0, 24), firefoxOutbound('l', 0, 0, 0, 24)]], mem)
  // 4 s interval: 1.6 s + 0.4 s + 0.2 s of encode time = 0.55 of wall time busy.
  const s = parity.aggregateSample([[firefoxOutbound('h', 4000, 1.6, 96, 24), firefoxOutbound('m', 4000, 0.4, 96, 24), firefoxOutbound('l', 4000, 0.2, 96, 24)]], mem)
  assert.ok(Math.abs(s.cpu - 0.55) < 1e-9, `cpu ${s.cpu}`)
  assert.equal(new parity.LevelController(0).classify({ ...s, framesTotal: 10, loss: 0, dropped: 0, decodeMs: 0, rttMs: 0 }), 'bad', 'a busy encoder is bad')
})

test('Firefox frame-rate shortfall counts only while the encoder is busy', () => {
  const busyMem = new Map()
  parity.aggregateSample([[firefoxOutbound('h', 0, 0, 0, 12)]], busyMem)
  const busy = parity.aggregateSample([[firefoxOutbound('h', 4000, 0.8, 48, 12)]], busyMem) // busy 0.2, fps 12 of 24
  assert.equal(busy.cpu, 0.2, 'encoder not busy: shortfall ignored')

  const saturatedMem = new Map()
  parity.aggregateSample([[firefoxOutbound('h', 0, 0, 0, 12)]], saturatedMem)
  const saturated = parity.aggregateSample([[firefoxOutbound('h', 4000, 2.4, 48, 12)]], saturatedMem) // busy 0.6
  assert.equal(saturated.cpu, 0.6)

  const shortMem = new Map()
  parity.aggregateSample([[firefoxOutbound('h', 0, 0, 0, 6)]], shortMem)
  const short = parity.aggregateSample([[firefoxOutbound('h', 4000, 1.6, 24, 6)]], shortMem) // busy 0.4 > 0.3, fps 6 of 24 -> shortfall 0.75
  assert.equal(short.cpu, 0.75, 'busy and far below target: shortfall wins')
})

test('a Firefox camera that is simply dark does not look like CPU saturation', () => {
  const mem = new Map()
  parity.aggregateSample([[firefoxOutbound('h', 0, 0, 0, 0)]], mem)
  const dark = parity.aggregateSample([[firefoxOutbound('h', 4000, 0.04, 2, 0)]], mem)
  assert.ok(dark.cpu < 0.05, `cpu ${dark.cpu}`)
})

test('missing fields are listed for the readout, and Firefox reports them', () => {
  const mem = new Map()
  const s = parity.aggregateSample([[inbound({ timestamp: 0 }), firefoxOutbound('h', 0, 0, 0, 24)]], mem)
  assert.ok(s.missing.includes('outbound-rtp.qualityLimitationDurations'))
  assert.ok(s.missing.includes('inbound-rtp.totalFreezesDuration'))
  assert.ok(!s.missing.includes('outbound-rtp.totalEncodeTime'))
  assert.deepEqual(s.missing, [...s.missing].sort())
})

test('Gecko thresholds trip earlier on freezes and jitter; Chromium defaults are unchanged', () => {
  const freeze = { loss: 0, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120, freeze: 0.06, jitterMs: 80, shortfall: 0, cpu: 0 }
  assert.equal(new parity.LevelController(0).classify(freeze), 'fair', 'Chromium: 6% frozen is not bad')
  assert.equal(new parity.LevelController(0, { bad: parity.GECKO_BAD }).classify(freeze), 'bad', 'Gecko: 6% frozen is bad')
  const jitter = { ...freeze, freeze: 0, jitterMs: 450 }
  assert.equal(new parity.LevelController(0, { bad: parity.GECKO_BAD }).classify(jitter), 'bad')
  assert.equal(new parity.LevelController(0).classify(jitter), 'fair')
})

test('the Firefox CPU proxy is only reached when Chromium-style cpu fields are absent (source check)', () => {
  assert.match(p0047, /\} else if \(cur\.encodeSec !== undefined && prev && prev\.encodeSec !== undefined/)
  assert.match(p0047, /readout\.missing = sample\.missing/)
})

// ---- Item 3: screen share ------------------------------------------------------------------------

test('Share Screen support no longer comes from a Firefox user-agent match', () => {
  assert.match(p0047, /-\s*\|\| \(window\.navigator\.userAgent\.match\('Firefox'\)\)/)
  assert.doesNotMatch(p0047, /\+.*userAgent\.match\('Firefox'\)/)
})

// ---- Item 4: in-call notice -----------------------------------------------------------------------

test('the notice shows once, on Firefox only, and only when the app config allows it', () => {
  const store = new Map()
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: true, enabled: true, storage }), true)
  notice.markFirefoxNoticeShown(storage)
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: true, enabled: true, storage }), false, 'once per browser')
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: false, enabled: true, storage: { getItem: () => null } }), false, 'not Firefox')
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: true, enabled: false, storage: { getItem: () => null } }), false, 'app config off')
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: true, enabled: true, storage: null }), false, 'no storage')
})

test('blocked storage never shows the notice and never throws', () => {
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.equal(notice.shouldShowFirefoxNotice({ isFirefox: true, enabled: true, storage: broken }), false)
  assert.doesNotThrow(() => notice.markFirefoxNoticeShown(broken))
})

test('the app config flag reaches the page with default on (PageController)', () => {
  assert.match(p0047, /\+\s*'commons_firefox_notice',\s*\n\+\s*Server::get\(IConfig::class\)->getAppValue\(Application::APP_ID, 'commons_firefox_notice', '1'\) === '1'/)
  assert.match(p0047, /loadState\('spreed', 'commons_firefox_notice', true\)/)
})

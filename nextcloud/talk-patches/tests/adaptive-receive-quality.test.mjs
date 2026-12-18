import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const patch = readFileSync(new URL('../patches/0031-adaptive-receive-quality.patch', import.meta.url), 'utf8')

// The governor is a new file in the patch: rebuild it from its added lines and import the real code.
function extractNewFile(path) {
  const start = patch.indexOf(`+++ b/${path}`)
  assert.ok(start >= 0, `${path} is in the patch`)
  const rest = patch.slice(start).split('\n').slice(1)
  const body = []
  for (const line of rest) {
    if (line.startsWith('diff --git')) break
    if (line.startsWith('@@')) continue
    if (line.startsWith('+')) body.push(line.slice(1))
  }
  return body.join('\n')
}
const dir = mkdtempSync(join(tmpdir(), 'commons-gov-'))
const file = join(dir, 'gov.mjs')
writeFileSync(file, extractNewFile('src/utils/webrtc/ReceivedVideoQualityGovernor.js'))
const { LevelController, aggregateSample, initialLevel, MAX_LEVEL } = await import(file)

const good = { loss: 0, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120 }
const bad = { loss: 0.08, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120 }
const cpuBad = { loss: 0, dropped: 0.3, decodeMs: 40, rttMs: 60, framesTotal: 120 }
const fair = { loss: 0.02, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120 }

test('starts at full rate for ordinary calls, one step down for big calls, two for Save-Data', () => {
  assert.equal(initialLevel(5), 0)
  assert.equal(initialLevel(12), 0)
  assert.equal(initialLevel(20), 1)
  assert.equal(initialLevel(3, { saveData: true }), 2)
})

test('a single bad sample does not step down; two in a row do', () => {
  const c = new LevelController(0)
  assert.equal(c.ingest(bad), null)
  assert.deepEqual(c.ingest(bad), { level: 1, reason: 'down' })
})

test('device overload (dropped frames, slow decode) steps down like a bad network', () => {
  const c = new LevelController(0)
  c.ingest(cpuBad)
  assert.equal(c.ingest(cpuBad)?.level, 1)
})

test('steps down all the way to the floor and no further', () => {
  const c = new LevelController(0)
  for (let i = 0; i < 40; i++) c.ingest(bad)
  assert.equal(c.level, MAX_LEVEL)
})

test('recovers one level after a sustained clean run, not after a blip', () => {
  const c = new LevelController(2)
  for (let i = 0; i < 7; i++) assert.equal(c.ingest(good), null)
  assert.equal(c.ingest(fair), null) // fair resets the clean run
  for (let i = 0; i < 7; i++) assert.equal(c.ingest(good), null)
  assert.deepEqual(c.ingest(good), { level: 1, reason: 'up' })
})

test('a step-up that fails quickly doubles the wait before the next probe (no flapping)', () => {
  const c = new LevelController(1)
  for (let i = 0; i < 8; i++) c.ingest(good)
  assert.equal(c.level, 0)
  c.ingest(good) // settle sample after the change
  c.ingest(bad); c.ingest(bad)
  assert.equal(c.level, 1)
  assert.equal(c.upHold, 16)
  c.ingest(good) // settle
  for (let i = 0; i < 15; i++) assert.equal(c.ingest(good), null)
  assert.equal(c.ingest(good)?.level, 0)
})

test('samples with no video frames are ignored', () => {
  const c = new LevelController(0)
  c.ingest({ loss: 1, dropped: 1, decodeMs: 99, framesTotal: 0 })
  c.ingest({ loss: 1, dropped: 1, decodeMs: 99, framesTotal: 0 })
  assert.equal(c.level, 0)
})

test('aggregateSample turns cumulative receive counters of several connections into interval rates', () => {
  const mem = new Map()
  const snap = (rx, lost, dec, drop, dt) => [
    { type: 'inbound-rtp', kind: 'video', id: 'v', packetsReceived: rx, packetsLost: lost, framesDecoded: dec, framesDropped: drop, totalDecodeTime: dt },
    { type: 'inbound-rtp', kind: 'audio', id: 'a', packetsReceived: 999, packetsLost: 999 },
    { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.08 },
  ]
  const first = aggregateSample([snap(1000, 0, 300, 0, 1.0), snap(500, 0, 300, 0, 1.0)], mem)
  assert.equal(first.framesTotal, 0) // no previous counters yet
  const s = aggregateSample([snap(1900, 100, 420, 0, 1.6), snap(1000, 0, 390, 30, 1.45)], mem)
  assert.equal(s.loss, 100 / 1500)
  assert.equal(s.dropped, 30 / 240)
  assert.ok(Math.abs(s.decodeMs - (1.05 * 1000) / 210) < 1e-9)
  assert.equal(s.rttMs, 80)
})

test('CallView maps levels to layers and no longer caps full rate at 8 participants', () => {
  const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
  const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')
  assert.match(removed, /const FULL_RATE_MAX_REMOTE = 8/)
  assert.doesNotMatch(added, /FULL_RATE_MAX_REMOTE/)
  assert.match(added, /if \(level <= 0\) \{\s*\n\+\s*spatial = SIMULCAST\.HIGH/)
  assert.match(added, /spatial = level >= 3 \? SIMULCAST\.MEDIUM : SIMULCAST\.HIGH/)
  assert.match(added, /spatial = level === 1 \? SIMULCAST\.MEDIUM : SIMULCAST\.LOW/)
  assert.match(added, /this\.commonsReceiveGovernor\?\.stop\(\)/)
})

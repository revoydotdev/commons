import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const GOV = 'src/utils/webrtc/ReceivedVideoQualityGovernor.js'
const p0031 = readFileSync(join(root, 'patches/0031-adaptive-receive-quality.patch'), 'utf8')
const p0045 = readFileSync(join(root, 'patches/0045-adaptive-quality-hardening.patch'), 'utf8')

// Rebuild the governor as 0031 created it, apply 0045's hunks for that file with git apply, and import
// the real code.
function newFileFrom(patch, path) {
  const start = patch.indexOf(`+++ b/${path}`)
  assert.ok(start >= 0, `${path} is in the patch`)
  const body = []
  for (const line of patch.slice(start).split('\n').slice(1)) {
    if (line.startsWith('diff --git')) break
    if (line.startsWith('@@')) continue
    if (line.startsWith('+')) body.push(line.slice(1))
  }
  return body.join('\n') + '\n'
}
const dir = mkdtempSync(join(tmpdir(), 'commons-gov45-'))
mkdirSync(join(dir, dirname(GOV)), { recursive: true })
writeFileSync(join(dir, GOV), newFileFrom(p0031, GOV))
writeFileSync(join(dir, '0045.patch'), p0045)
execFileSync('git', ['apply', `--include=${GOV}`, '0045.patch'], { cwd: dir })
const modFile = join(dir, 'gov.mjs')
copyFileSync(join(dir, GOV), modFile)
const gov = await import(modFile)
const { LevelController, aggregateSample, acquireController, releaseController, spatialFor, startGovernor, DEFAULTS } = gov

const base = { loss: 0, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120 }
const good = { ...base, freeze: 0, jitterMs: 80, shortfall: 0, cpu: 0 }

function stepsDownOn(sample) {
  const c = new LevelController(0)
  c.ingest(sample)
  return c.ingest(sample)?.level === 1
}

test('stutter and saturation signals each step down on their own', () => {
  assert.ok(stepsDownOn({ ...base, freeze: 0.2 }), 'freezes')
  assert.ok(stepsDownOn({ ...base, jitterMs: 900 }), 'jitter-buffer growth')
  assert.ok(stepsDownOn({ ...base, shortfall: 0.5 }), 'frames received but not decoded')
  assert.ok(stepsDownOn({ ...base, cpu: 0.9 }), 'CPU-limited encoder')
})

test('missing metrics (Firefox, Safari) are neutral and still allow recovery', () => {
  const c = new LevelController(1)
  let change = null
  for (let i = 0; i < DEFAULTS.goodSamplesToStepUp && !change; i++) change = c.ingest(base)
  assert.deepEqual(change, { level: 0, reason: 'up' })
})

test('a moderate jitter buffer blocks step-up without stepping down', () => {
  const c = new LevelController(2)
  for (let i = 0; i < 30; i++) assert.equal(c.ingest({ ...good, jitterMs: 400 }), null)
  assert.equal(c.level, 2)
})

const inbound = (o) => ({ type: 'inbound-rtp', kind: 'video', id: 'v1', ...o })

test('aggregateSample turns freeze, jitter-buffer and received-frame counters into interval ratios', () => {
  const mem = new Map()
  aggregateSample([[inbound({ timestamp: 0, framesDecoded: 0, framesReceived: 0, framesDropped: 0, totalFreezesDuration: 0, jitterBufferDelay: 0, jitterBufferEmittedCount: 0 })]], mem)
  const s = aggregateSample([[inbound({ timestamp: 4000, framesDecoded: 60, framesReceived: 120, framesDropped: 0, totalFreezesDuration: 1, jitterBufferDelay: 60, jitterBufferEmittedCount: 100 })]], mem)
  assert.equal(s.freeze, 0.25)
  assert.equal(s.jitterMs, 600)
  assert.equal(s.shortfall, 0.5)
  assert.equal(new LevelController(0).classify(s), 'bad')
})

test('CPU saturation comes from the outbound encoder: limitation durations, else the instantaneous reason', () => {
  const out = (o) => ({ type: 'outbound-rtp', kind: 'video', id: 'o1', ...o })
  const mem = new Map()
  aggregateSample([[out({ timestamp: 0, qualityLimitationDurations: { cpu: 0 } })]], mem)
  assert.equal(aggregateSample([[out({ timestamp: 4000, qualityLimitationDurations: { cpu: 3 } })]], mem).cpu, 0.75)
  assert.equal(aggregateSample([[out({ timestamp: 0, qualityLimitationReason: 'cpu' })]], new Map()).cpu, 1)
  assert.equal(aggregateSample([[out({ timestamp: 0, qualityLimitationReason: 'bandwidth' })]], new Map()).cpu, 0)
  assert.equal(aggregateSample([[inbound({ timestamp: 0 })]], new Map()).cpu, undefined)
})

test('a remount of the same call resumes level and backoff; another call or a stale one starts fresh', () => {
  const t0 = 1_000_000
  const { controller: c1, resumed: r1 } = acquireController('tokA', 0, t0)
  assert.equal(r1, false)
  c1.ingest({ ...base, loss: 0.1 })
  c1.ingest({ ...base, loss: 0.1 })
  c1.upHold = 32
  assert.equal(c1.level, 1)
  releaseController('tokA', t0 + 1000)

  const { controller: c2, resumed } = acquireController('tokA', 0, t0 + 2000)
  assert.equal(resumed, true)
  assert.equal(c2.level, 1, 'level survives the remount')
  assert.equal(c2.upHold, 32, 'oscillation backoff survives the remount')
  assert.equal(c2.ingest(good), null, 'first interval after a remount is ignored (no stats baseline)')

  assert.equal(acquireController('tokB', 0, t0 + 2000).resumed, false)
  releaseController('tokA', t0 + 3000)
  assert.equal(acquireController('tokA', 0, t0 + 3000 + DEFAULTS.resumeTtlMs + 1).resumed, false)
})

test('recovery after a remount still takes the full clean run per level', () => {
  const { controller } = acquireController('tokC', 3, 5_000)
  releaseController('tokC', 6_000)
  const { controller: c } = acquireController('tokC', 0, 7_000)
  assert.equal(c, controller)
  let samples = 0
  while (c.level === 3 && samples < 100) { c.ingest(good); samples++ }
  assert.ok(samples >= DEFAULTS.goodSamplesToStepUp + DEFAULTS.settleSamples, `stepped up after ${samples} samples`)
})

test('camera layer mapping; screen shares never pass through it', () => {
  const L = { HIGH: 2, MEDIUM: 1, LOW: 0 }
  assert.deepEqual([0, 1, 2, 3].map((l) => spatialFor(l, false, L)), [2, 1, 0, 0])
  assert.deepEqual([0, 1, 2, 3].map((l) => spatialFor(l, true, L)), [2, 2, 2, 1])
  const callView = p0045.slice(p0045.indexOf('+++ b/src/components/CallView/CallView.vue'))
  assert.ok(!/^\+.*setSimulcastScreenQuality/m.test(callView))
  assert.match(callView, /^\+.*setSimulcastVideoQuality\(commonsSpatialFor\(this\.commonsReceiveLevel, isMain, SIMULCAST\), SIMULCAST\.HIGH\)/m)
})

test('CallView keys the governor by the call, samples the publisher and applies the resumed level', () => {
  assert.match(p0045, /^\+\t\t\tkey: this\.token,$/m)
  assert.match(p0045, /^\+\t\t\t\t\.concat\(\[localCallParticipantModel\.get\('peer'\)\?\.pc\]\)$/m)
  assert.match(p0045, /^\+\t\tthis\.commonsReceiveLevel = this\.commonsReceiveGovernor\.level$/m)
})

test('startGovernor publishes window.__commonsVideoLevel and a takeover leaves the session to the new view', () => {
  globalThis.window = {}
  const g1 = startGovernor({ key: 'tokD', level: 2, getPeerConnections: () => [], onLevelChange() {} })
  assert.equal(window.__commonsVideoLevel.level, 2)
  assert.equal(window.__commonsVideoLevel.reason, 'start')
  const g2 = startGovernor({ key: 'tokD', level: 0, getPeerConnections: () => [], onLevelChange() {} })
  assert.equal(g2.resumed, true)
  assert.equal(g2.level, 2)
  g1.stop() // the old view unmounting after the new one mounted must not pause the session
  g2.stop()
  const g3 = startGovernor({ key: 'tokD', level: 0, getPeerConnections: () => [], onLevelChange() {} })
  assert.equal(g3.resumed, true)
  assert.equal(window.__commonsVideoLevel.reason, 'resumed')
  g3.stop()
  delete globalThis.window
})

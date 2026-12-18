// Commons 0065: the receive governor ignores this viewer's own encoder. Rebuilds the governor as the
// series has it after 0065 (0031, then 0045, 0047 and 0065 applied with git apply) and imports the result.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const GOV = 'src/utils/webrtc/ReceivedVideoQualityGovernor.js'
const patch = (name) => readFileSync(join(root, 'patches', name), 'utf8')
const p0031 = patch('0031-adaptive-receive-quality.patch')
const p0045 = patch('0045-adaptive-quality-hardening.patch')
const p0047 = patch('0047-firefox-parity.patch')
const p0065 = patch('0065-receive-governor-no-local-cpu.patch')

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

const dir = mkdtempSync(join(tmpdir(), 'commons-gov65-'))
mkdirSync(join(dir, dirname(GOV)), { recursive: true })
writeFileSync(join(dir, GOV), newFileFrom(p0031, GOV))
for (const [name, text] of [['0045.patch', p0045], ['0047.patch', p0047], ['0065.patch', p0065]]) {
	writeFileSync(join(dir, name), text)
	execFileSync('git', ['apply', `--include=${GOV}`, name], { cwd: dir })
}
const modFile = join(dir, 'gov65.mjs')
copyFileSync(join(dir, GOV), modFile)
const gov = await import(modFile)
const { LevelController, aggregateSample, DEFAULTS } = gov

const base = { loss: 0, dropped: 0, decodeMs: 4, rttMs: 60, framesTotal: 120, freeze: 0, jitterMs: 80, shortfall: 0 }

test('cpu is neither a bad nor a good threshold any more', () => {
	assert.equal('cpu' in DEFAULTS.bad, false)
	assert.equal('cpu' in DEFAULTS.good, false)
	assert.equal('sendTargetFps' in DEFAULTS, false, 'the frame-rate target only served the CPU proxy')
})

test('a CPU-limited local encoder does not step received tiles down', () => {
	const c = new LevelController(0)
	assert.equal(c.classify({ ...base, cpu: 0.9 }), 'good')
	assert.equal(c.ingest({ ...base, cpu: 0.9 }), null)
	assert.equal(c.ingest({ ...base, cpu: 0.9 }), null, 'two saturated samples in a row still change nothing')
	assert.equal(c.level, 0)
})

test('a CPU-limited local encoder does not block stepping up', () => {
	const c = new LevelController(1)
	let change = null
	for (let i = 0; i < DEFAULTS.goodSamplesToStepUp && !change; i++) change = c.ingest({ ...base, cpu: 1 })
	assert.deepEqual(change, { level: 0, reason: 'up' })
})

test('the other stutter signals still step down (decode cost is covered by decodeMs, dropped, shortfall)', () => {
	const stepsDown = (s) => {
		const c = new LevelController(0)
		c.ingest(s)
		return c.ingest(s)?.level === 1
	}
	assert.ok(stepsDown({ ...base, freeze: 0.2 }))
	assert.ok(stepsDown({ ...base, jitterMs: 900 }))
	assert.ok(stepsDown({ ...base, shortfall: 0.5 }))
	assert.ok(stepsDown({ ...base, dropped: 0.3 }))
})

test('the sampler reads no outbound stats and keeps no outbound memory', () => {
	const memory = new Map()
	const outbound = { type: 'outbound-rtp', kind: 'video', id: 'o1', timestamp: 0, qualityLimitationDurations: { cpu: 0 }, totalEncodeTime: 0, framesEncoded: 0 }
	const outbound2 = { ...outbound, timestamp: 4000, qualityLimitationDurations: { cpu: 3.6 }, totalEncodeTime: 2, framesEncoded: 96 }
	aggregateSample([[outbound]], memory)
	const s = aggregateSample([[outbound2]], memory)
	assert.equal('cpu' in s, false)
	assert.equal(memory.size, 0)
	assert.ok(!s.missing.some((m) => m.startsWith('outbound-rtp.')), 'outbound fields are not part of the readout')
})

test('inbound sampling is unchanged', () => {
	const memory = new Map()
	const inbound = (t, lost, decoded) => ({ type: 'inbound-rtp', kind: 'video', id: 'v1', timestamp: t, packetsReceived: 100 * (t / 4000 + 1), packetsLost: lost, framesDecoded: decoded, framesDropped: 0, totalDecodeTime: 0.1 * (t / 4000 + 1), totalFreezesDuration: 0, jitterBufferDelay: 1, jitterBufferEmittedCount: decoded, framesReceived: decoded })
	aggregateSample([[inbound(0, 0, 0)]], memory)
	const s = aggregateSample([[inbound(4000, 4, 96)]], memory)
	assert.equal(s.loss, 4 / 104)
	assert.equal(memory.size, 1)
})

test('the publishing connection is no longer passed to the governor', () => {
	assert.match(p0065, /^-\s+\.concat\(\[localCallParticipantModel\.get\('peer'\)\?\.pc\]\)$/m)
	assert.match(p0065, /^-\s+sendTargetFps: firefoxSendProfile\(isAndroid\)\.maxFramerate,$/m)
})

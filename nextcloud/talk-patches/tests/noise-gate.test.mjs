// 0076-mic-noise-gate: the real DSP (overlay/src/utils/noiseGate.js) on synthetic signals, plus static
// checks that the patch/overlay wire the node onto the local microphone path only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NoiseGate, DEFAULTS, passthrough } from '../overlay/src/utils/noiseGate.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SR = 48000
const ms = (t) => Math.round(t * SR / 1000)
const dbAmp = (db) => 10 ** (db / 20)

// deterministic PRNG
function rng(seed = 1) {
	let s = seed >>> 0
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0
		return s / 4294967296 * 2 - 1
	}
}

/** Add a speech-like voiced signal (harmonic stack, 4 Hz AM) of `rmsDb` into buf over [from, to) samples. */
function addSpeech(buf, from, to, rmsDb = -26, f0 = 140) {
	const amp = dbAmp(rmsDb)
	let peak = 0
	const tmp = new Float32Array(to - from)
	for (let i = 0; i < tmp.length; i++) {
		const t = i / SR
		let v = 0
		for (let h = 1; h <= 12; h++) {
			v += Math.sin(2 * Math.PI * f0 * h * t) / h
		}
		tmp[i] = v * (0.75 + 0.25 * Math.sin(2 * Math.PI * 4 * t))
		peak += tmp[i] * tmp[i]
	}
	const norm = amp / Math.sqrt(peak / tmp.length)
	for (let i = 0; i < tmp.length; i++) buf[from + i] += tmp[i] * norm
}

function addNoise(buf, db, seed = 7) {
	const r = rng(seed)
	const a = dbAmp(db) * Math.sqrt(3)
	for (let i = 0; i < buf.length; i++) buf[i] += r() * a
}

/** Broadband click: `dur` ms of white noise with a fast decay, peak `peakDb` re full scale. */
function addClick(buf, at, dur, peakDb, seed = 3) {
	const r = rng(seed)
	const n = ms(dur)
	for (let i = 0; i < n; i++) {
		buf[at + i] += r() * dbAmp(peakDb) * Math.exp(-3 * i / n)
	}
}

function run(input, opts, block = 128) {
	const gate = new NoiseGate(SR, opts)
	const out = new Float32Array(input.length)
	for (let i = 0; i < input.length; i += block) {
		const end = Math.min(input.length, i + block)
		const inb = input.subarray(i, end)
		const outb = out.subarray(i, end)
		gate.process([inb], [outb])
	}
	return { out, latency: gate.latencySamples }
}

const rmsDb = (b, from, to) => {
	let s = 0
	for (let i = from; i < to; i++) s += b[i] * b[i]
	return 10 * Math.log10(s / (to - from) + 1e-30)
}

test('sustained voiced speech passes with < 1 dB loss after onset', () => {
	const x = new Float32Array(SR * 2)
	addNoise(x, -75)
	addSpeech(x, ms(500), ms(1500))
	const { out, latency } = run(x)
	// compare 100 ms after onset to the end, aligned for latency
	const a = ms(600)
	const b = ms(1450)
	const loss = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(Math.abs(loss) < 1, `loss ${loss.toFixed(2)} dB`)
})

test('speech onset is not clipped beyond the attack (every onset sample >= -3 dB after attack)', () => {
	const x = new Float32Array(SR * 2)
	addNoise(x, -75)
	addSpeech(x, ms(500), ms(1200))
	const { out, latency } = run(x)
	// first 5 ms after onset may ramp; from 5 ms on the output must be within 3 dB of input
	const a = ms(505)
	const b = ms(560)
	const loss = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(loss < 3, `onset loss ${loss.toFixed(2)} dB`)
	// whole first 5 ms: no worse than the floor
	const l5 = rmsDb(x, ms(500), ms(505)) - rmsDb(out, ms(500) + latency, ms(505) + latency)
	assert.ok(l5 < 10, `first 5 ms ${l5.toFixed(2)} dB`)
})

test('a fricative-like unvoiced sustained burst (60 ms noise) is not chopped', () => {
	const x = new Float32Array(SR * 2)
	addNoise(x, -75)
	const r = rng(11)
	for (let i = ms(500); i < ms(560); i++) x[i] += r() * dbAmp(-30) * Math.sqrt(3)
	const { out, latency } = run(x)
	const a = ms(515)
	const b = ms(555)
	const loss = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(loss < 3, `fricative loss ${loss.toFixed(2)} dB`)
})

test('isolated 2-5 ms clicks at speech-pause level are attenuated >= 10 dB', () => {
	for (const dur of [2, 3, 5]) {
		const x = new Float32Array(SR * 2)
		addNoise(x, -72)
		// speech first, so the gate has been open and has to close again via hold/release
		addSpeech(x, ms(100), ms(600))
		const at = ms(1400)
		addClick(x, at, dur, -28)
		const { out, latency } = run(x)
		const lo = at - ms(1)
		const hi = at + ms(dur) + ms(4)
		const att = rmsDb(x, lo, hi) - rmsDb(out, lo + latency, hi + latency)
		assert.ok(att >= 10, `${dur} ms click attenuated only ${att.toFixed(1)} dB`)
	}
})

test('clicks from a cold start (gate never opened) are attenuated >= 10 dB', () => {
	const x = new Float32Array(SR * 3)
	addNoise(x, -72)
	const ats = [ms(1500), ms(1900), ms(2300)]
	ats.forEach((at, i) => addClick(x, at, [2, 4, 5][i], -26, 5 + i))
	const { out, latency } = run(x)
	for (const at of ats) {
		const att = rmsDb(x, at, at + ms(8)) - rmsDb(out, at + latency, at + ms(8) + latency)
		assert.ok(att >= 10, `click attenuated only ${att.toFixed(1)} dB`)
	}
})

test('repeated typing (clicks every 120 ms) stays attenuated', () => {
	const x = new Float32Array(SR * 4)
	addNoise(x, -72)
	for (let t = 1000; t < 3500; t += 120) addClick(x, ms(t), 3, -30, t)
	const { out, latency } = run(x)
	const a = ms(1500)
	const b = ms(3400)
	const att = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(att >= 10, `typing attenuated only ${att.toFixed(1)} dB`)
})

test('a click overlapping speech does not over-duck the speech', () => {
	const x = new Float32Array(SR * 2)
	addNoise(x, -72)
	addSpeech(x, ms(300), ms(1500))
	for (let t = 600; t < 1300; t += 90) addClick(x, ms(t), 3, -24, t)
	const ref = new Float32Array(SR * 2)
	addNoise(ref, -72)
	addSpeech(ref, ms(300), ms(1500))
	const { out, latency } = run(x)
	const a = ms(500)
	const b = ms(1400)
	const loss = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(Math.abs(loss) < 3, `speech+clicks changed by ${loss.toFixed(2)} dB`)
})

test('pause between phrases and noise floor go to the floor attenuation, never below, never a hard mute', () => {
	const x = new Float32Array(SR * 4)
	addNoise(x, -62) // background between phrases, below the thresholds
	addSpeech(x, ms(200), ms(800))
	const { out, latency } = run(x)
	const a = ms(2500)
	const b = ms(3900)
	const att = rmsDb(x, a, b) - rmsDb(out, a + latency, b + latency)
	assert.ok(Math.abs(att - -DEFAULTS.floorDb) < 1, `floor attenuation ${att.toFixed(2)} dB`)
	assert.ok(out.subarray(a, b).some((v) => v !== 0), 'must attenuate, not mute')
})

test('hold keeps the gate open ~250 ms after speech, then it releases', () => {
	const x = new Float32Array(SR * 3)
	addNoise(x, -70)
	addSpeech(x, ms(200), ms(1000))
	const { out, latency } = run(x)
	// 100 ms after speech ends the (decaying) tail region is still open: noise is passed at unity
	const at = rmsDb(x, ms(1050), ms(1150)) - rmsDb(out, ms(1050) + latency, ms(1150) + latency)
	assert.ok(Math.abs(at) < 1.5, `during hold ${at.toFixed(2)} dB`)
	const late = rmsDb(x, ms(2000), ms(2900)) - rmsDb(out, ms(2000) + latency, ms(2900) + latency)
	assert.ok(late > 14, `after release ${late.toFixed(2)} dB`)
})

test('quiet trailing speech above the close threshold stays open (hysteresis)', () => {
	const x = new Float32Array(SR * 2)
	addNoise(x, -80)
	addSpeech(x, ms(100), ms(600), -30)
	addSpeech(x, ms(600), ms(1400), -50) // above close (-54), below open (-48)
	const { out, latency } = run(x)
	const loss = rmsDb(x, ms(800), ms(1300)) - rmsDb(out, ms(800) + latency, ms(1300) + latency)
	assert.ok(Math.abs(loss) < 1, `quiet tail ${loss.toFixed(2)} dB`)
})

test('no NaN/Infinity/denormal blowups on hostile input, any block size, multichannel', () => {
	const n = SR
	const a = new Float32Array(n)
	const b = new Float32Array(n)
	const r = rng(99)
	for (let i = 0; i < n; i++) {
		a[i] = r() * 0.3
		b[i] = r() * 0.3
	}
	a[100] = NaN
	a[200] = Infinity
	a[300] = -Infinity
	b[400] = 1e30
	for (let i = 20000; i < 30000; i++) a[i] = 1e-40 // denormals
	for (const block of [1, 7, 128, 1000]) {
		const g = new NoiseGate(SR)
		const oa = new Float32Array(n)
		const ob = new Float32Array(n)
		for (let i = 0; i < n; i += block) {
			const e = Math.min(n, i + block)
			g.process([a.subarray(i, e), b.subarray(i, e)], [oa.subarray(i, e), ob.subarray(i, e)])
		}
		for (let i = 0; i < n; i++) {
			assert.ok(Number.isFinite(oa[i]) && Number.isFinite(ob[i]), `non-finite at ${i} block ${block}`)
			assert.ok(Math.abs(oa[i]) < 1.0001 && Math.abs(ob[i]) < 1.0001)
			assert.ok(oa[i] === 0 || Math.abs(oa[i]) >= 1.2e-38, `denormal at ${i}`)
		}
	}
})

test('silence in, silence out (no limit-cycle noise); gain never exceeds unity', () => {
	const x = new Float32Array(SR)
	const { out } = run(x)
	assert.ok(out.every((v) => v === 0))
	const y = new Float32Array(SR)
	addSpeech(y, 0, SR, -20)
	const r = run(y).out
	let peak = 0
	for (const v of y) peak = Math.max(peak, Math.abs(v))
	assert.ok(r.every((v) => Math.abs(v) <= peak * 1.0001))
})

test('block size does not change the result', () => {
	const x = new Float32Array(SR)
	addNoise(x, -65)
	addSpeech(x, ms(200), ms(700))
	addClick(x, ms(850), 3, -28)
	const a = run(x, {}, 128).out
	const b = run(x, {}, 33).out
	for (let i = 0; i < a.length; i++) assert.equal(a[i], b[i])
})

test('bypass is bit-exact passthrough, in place and copy', () => {
	const x = new Float32Array(4096)
	addNoise(x, -30)
	x[10] = -0
	const copy = new Float32Array(4096)
	passthrough([x], [copy])
	for (let i = 0; i < x.length; i++) assert.ok(Object.is(x[i], copy[i]))
	const same = Float32Array.from(x)
	passthrough([same], [same])
	for (let i = 0; i < x.length; i++) assert.ok(Object.is(x[i], same[i]))
})

test('default parameters match the documented conservative values', () => {
	assert.equal(DEFAULTS.floorDb, -18)
	assert.equal(DEFAULTS.holdMs, 250)
	assert.equal(DEFAULTS.attackMs, 5)
	assert.equal(DEFAULTS.releaseMs, 200)
	assert.ok(DEFAULTS.openDb - DEFAULTS.closeDb >= 3, 'hysteresis')
	assert.ok(DEFAULTS.lookaheadMs >= DEFAULTS.segMs * 3 + DEFAULTS.attackMs)
})

// --- wiring ------------------------------------------------------------------------------------------
const patch = readFileSync(join(root, 'patches/0076-mic-noise-gate.patch'), 'utf8')
const node = readFileSync(join(root, 'overlay/src/utils/media/pipeline/NoiseGate.js'), 'utf8')

test('the patch inserts the gate on the microphone path only (after noise suppression)', () => {
	assert.match(patch, /import NoiseGate from '..\/..\/media\/pipeline\/NoiseGate\.js'/)
	assert.match(patch, /\+\s*this\._noiseSuppressor\.connectTrackSink\('default', this\._noiseGate\)/)
	assert.match(patch, /\+\s*this\._noiseGate\.connectTrackSink\('default', this\._trackToStream, 'audio'\)/)
	assert.match(patch, /\+\s*this\._noiseGate\.connectTrackSink\('default', this\._trackToSentStream, 'audio'\)/)
	// the speaking monitor keeps its direct feed, and screen sharing code is untouched
	assert.doesNotMatch(patch, /getscreenmedia|screeningProfile|peer\.js/)
	assert.match(patch, /^-\s*this\._noiseSuppressor\.connectTrackSink\('default', this\._trackToStream, 'audio'\)/m)
})

test('the node follows the noise-suppression setting and the screening room, and is a clean passthrough when off', () => {
	assert.match(node, /noiseSuppressionWithModel/)
	assert.match(node, /getItem\('noiseSuppression'\)/)
	assert.match(node, /isScreeningRoom/)
	assert.match(node, /_setOutputTrack\('default', track\)/)
	assert.match(node, /commons-noise-gate/)
	assert.doesNotMatch(node, /getDisplayMedia|getScreenMedia/)
})

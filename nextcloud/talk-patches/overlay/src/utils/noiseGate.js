/**
 * 0076-mic-noise-gate: conservative microphone noise gate (downward expander + transient ducker).
 *
 * This file is BOTH the pure DSP (no Web Audio API, testable with plain node) and, at the bottom, the
 * AudioWorkletProcessor that wraps it. It is loaded as a worklet module as-is (an emitted asset, like
 * the RNNoise worklet), so it must stay self-contained: no imports.
 *
 * Signal flow (mono detector, same gain applied to every channel):
 *
 *   in --+--> delay (lookahead) ------------------------------> x gain --> out
 *        |                                                          ^
 *        +--> detector: sustained-energy gate + HF click ducker ----+
 *
 * 1. Downward expander with hysteresis. The gate OPENS only when the last three 4 ms segments (12 ms)
 *    each carry energy above the open threshold and none is much weaker than the strongest one. A
 *    keyboard click or desk tap is a burst of a few ms (or a fast decay), so it can never fill all three
 *    segments evenly; speech, including a fricative or the vowel after a plosive, does. The gate then
 *    stays open while the 20 ms envelope is above the (lower) close threshold, plus a 250 ms hold, and
 *    voiced (low-frequency dominated) energy keeps it open down to a lower level still. When closed the
 *    signal is attenuated to `floorDb`, never muted. Attack ~5 ms, release ~200 ms.
 * 2. The lookahead delay is longer than the open decision plus the attack, so an onset that opens the
 *    gate is fully open by the time its first sample leaves the delay line: no chopped onsets.
 * 3. Click ducker for clicks that land on top of speech (gate already open): a burst that is mostly
 *    above 3 kHz and 12 dB over the long-term high-frequency background ducks by `clickDuckDb` for at
 *    most `clickMaxMs`. A sustained fricative, which is also high-frequency, is therefore ducked only
 *    for its first few ms.
 *
 * Everything is a bounded one-pole/sliding sum, inputs are sanitised and denormals flushed.
 */

export const DEFAULTS = Object.freeze({
	openDb: -48, // power threshold to open (dB re full scale)
	closeDb: -54, // power threshold to stay open (hysteresis)
	voicedKeepDb: -6, // extra margin below closeDb at which low-frequency (voiced) energy keeps it open
	holdMs: 250,
	attackMs: 5, // time to ~95% when opening
	releaseMs: 200, // time to ~95% when closing
	floorDb: -18, // gain when closed
	lookaheadMs: 18,
	segMs: 4, // three segments are examined
	flatness: 0.25, // weakest segment must reach this fraction of the strongest (power)
	clickRatioDb: 12, // HF burst over long-term HF background
	clickDuckDb: -6,
	clickMaxMs: 10,
	clickReleaseMs: 8,
})

const dbToPow = (db) => 10 ** (db / 10)
const dbToAmp = (db) => 10 ** (db / 20)
/** One-pole smoothing coefficient reaching ~95% in `ms` (3 time constants). */
const coefFor = (ms, sr) => 1 - Math.exp(-3 / Math.max(1, (ms * sr) / 1000))
/** One-pole coefficient with time constant `ms`. */
const tauCoef = (ms, sr) => 1 - Math.exp(-1 / Math.max(1, (ms * sr) / 1000))
const lpCoef = (hz, sr) => 1 - Math.exp(-2 * Math.PI * hz / sr)
const TINY = 1e-30

export class NoiseGate {
	/**
	 * @param {number} sampleRate in Hz
	 * @param {object} [options] overrides for DEFAULTS
	 */
	constructor(sampleRate, options = {}) {
		const o = { ...DEFAULTS, ...options }
		const sr = sampleRate
		this.sampleRate = sr
		this.opts = o

		this.openP = dbToPow(o.openDb)
		this.closeP = dbToPow(o.closeDb)
		this.voicedCloseP = dbToPow(o.closeDb + o.voicedKeepDb)
		this.floorGain = dbToAmp(o.floorDb)
		this.duckGain = dbToAmp(o.clickDuckDb)
		this.clickRatio = dbToPow(o.clickRatioDb)
		this.flatness = o.flatness

		this.delay = Math.max(1, Math.round(o.lookaheadMs * sr / 1000))
		this.seg = Math.max(1, Math.round(o.segMs * sr / 1000))
		this.holdSamples = Math.round(o.holdMs * sr / 1000)
		this.clickMaxSamples = Math.round(o.clickMaxMs * sr / 1000)

		this.cAttack = coefFor(o.attackMs, sr)
		this.cRelease = coefFor(o.releaseMs, sr)
		this.cDuckAttack = tauCoef(0.3, sr)
		this.cDuckRelease = coefFor(o.clickReleaseMs, sr)
		this.cLf = lpCoef(1200, sr)
		this.cHf = lpCoef(3000, sr)
		this.cFast = tauCoef(1, sr)
		this.cSlow = tauCoef(20, sr)
		this.cHfLong = tauCoef(100, sr)
		this.cHfLongFrozen = tauCoef(1000, sr)

		this.channels = 0
		this.rings = [] // per-channel delay lines
		this.ringLen = this.delay + 1
		this.pos = 0 // shared write index into the delay lines

		// squared-signal history for the three 4 ms segments
		this.sq = new Float64Array(this.seg * 3 + 1)
		this.sqPos = 0
		this.s0 = 0 // sums of x^2 over the latest / middle / oldest segment
		this.s1 = 0
		this.s2 = 0

		this.lf = 0 // low-pass state
		this.hfLp = 0
		this.eSlow = 0
		this.eLf = 0
		this.eFast = 0
		this.eHf = 0
		this.eHfLong = 0

		this.open = false
		this.hold = 0
		this.gate = 1 // start open: the first samples of a call are never attenuated
		this.duck = 1
		this.clickAge = 0
		this.refractory = false
	}

	/** Reset all state (the gate starts open). */
	reset() {
		const fresh = new NoiseGate(this.sampleRate, this.opts)
		Object.assign(this, fresh)
	}

	_ensureChannels(n) {
		while (this.rings.length < n) {
			this.rings.push(new Float32Array(this.ringLen))
		}
		this.channels = n
	}

	/**
	 * Process one block. `inputs[c]` and `outputs[c]` are Float32Arrays of the same length; they may be
	 * the same array. Output is delayed by `latencySamples`.
	 *
	 * @param {Float32Array[]} inputs
	 * @param {Float32Array[]} outputs
	 */
	process(inputs, outputs) {
		const nCh = Math.min(inputs.length, outputs.length)
		if (nCh === 0) {
			return
		}
		this._ensureChannels(nCh)
		const len = inputs[0].length
		const D = this.delay
		const S = this.seg
		const sqLen = this.sq.length
		const rl = this.ringLen

		for (let n = 0; n < len; n++) {
			// --- mono detector on the undelayed input -------------------------------------------
			let m = 0
			for (let c = 0; c < nCh; c++) {
				let v = inputs[c][n]
				if (!(v === v) || v > 8 || v < -8) { // NaN / Infinity / absurd
					v = 0
				}
				m += v
			}
			m /= nCh

			const q = m * m
			const sp = this.sqPos
			this.sq[sp] = q
			this.s0 += q - this.sq[(sp - S + sqLen) % sqLen]
			this.s1 += this.sq[(sp - S + sqLen) % sqLen] - this.sq[(sp - 2 * S + sqLen) % sqLen]
			this.s2 += this.sq[(sp - 2 * S + sqLen) % sqLen] - this.sq[(sp - 3 * S + sqLen) % sqLen]
			this.sqPos = (sp + 1) % sqLen
			if (this.s0 < 0) this.s0 = 0
			if (this.s1 < 0) this.s1 = 0
			if (this.s2 < 0) this.s2 = 0

			this.lf += this.cLf * (m - this.lf)
			this.hfLp += this.cHf * (m - this.hfLp)
			const hf = m - this.hfLp

			this.eSlow += this.cSlow * (q - this.eSlow)
			this.eLf += this.cSlow * (this.lf * this.lf - this.eLf)
			this.eFast += this.cFast * (q - this.eFast)
			this.eHf += this.cFast * (hf * hf - this.eHf)
			if (this.eSlow < TINY) this.eSlow = 0
			if (this.eLf < TINY) this.eLf = 0
			if (this.eFast < TINY) this.eFast = 0
			if (this.eHf < TINY) this.eHf = 0

			// --- sustained-energy gate ----------------------------------------------------------
			const p0 = this.s0 / S
			const p1 = this.s1 / S
			const p2 = this.s2 / S
			const pMin = Math.min(p0, p1, p2)
			const pMax = Math.max(p0, p1, p2)
			if (!this.open) {
				if (pMin > this.openP && pMin >= this.flatness * pMax) {
					this.open = true
					this.hold = this.holdSamples
				}
			} else {
				const voiced = this.eLf > 0.5 * this.eSlow
				const keep = this.eSlow > this.closeP || (voiced && this.eSlow > this.voicedCloseP)
				if (keep) {
					this.hold = this.holdSamples
				} else if (--this.hold <= 0) {
					this.open = false
				}
			}
			const target = this.open ? 1 : this.floorGain
			this.gate += (target > this.gate ? this.cAttack : this.cRelease) * (target - this.gate)

			// --- click ducker -------------------------------------------------------------------
			const hfBurst = this.eHf > this.clickRatio * this.eHfLong
				&& this.eHf > this.openP * 0.1
				&& this.eHf > 0.5 * this.eFast
			if (hfBurst) {
				if (!this.refractory && ++this.clickAge > this.clickMaxSamples) {
					this.refractory = true
				}
			} else {
				this.clickAge = 0
				this.refractory = false
			}
			this.eHfLong += (hfBurst ? this.cHfLongFrozen : this.cHfLong) * (this.eHf - this.eHfLong)
			if (this.eHfLong < TINY) this.eHfLong = 0
			const duckTarget = hfBurst && !this.refractory ? this.duckGain : 1
			this.duck += (duckTarget < this.duck ? this.cDuckAttack : this.cDuckRelease) * (duckTarget - this.duck)

			const gain = Math.min(this.gate, this.duck)

			// --- delayed audio path -------------------------------------------------------------
			const wp = this.pos
			const rp = (wp + rl - D) % rl
			for (let c = 0; c < nCh; c++) {
				let v = inputs[c][n]
				if (!(v === v) || v > 8 || v < -8) {
					v = 0
				}
				const ring = this.rings[c]
				const delayed = ring[rp]
				ring[wp] = v
				let y = delayed * gain
				if (y > -1e-25 && y < 1e-25) y = 0
				outputs[c][n] = y
			}
			this.pos = (wp + 1) % rl
		}
	}

	/** @return {number} delay added to the audio, in samples */
	get latencySamples() {
		return this.delay
	}
}

/**
 * Bit-exact passthrough used when the gate is disabled (kept here so tests can assert the contract).
 *
 * @param {Float32Array[]} inputs
 * @param {Float32Array[]} outputs
 */
export function passthrough(inputs, outputs) {
	for (let c = 0; c < Math.min(inputs.length, outputs.length); c++) {
		if (outputs[c] !== inputs[c]) {
			outputs[c].set(inputs[c])
		}
	}
}

// --- AudioWorklet wrapper (only runs inside an AudioWorkletGlobalScope) -----------------------------
/* global AudioWorkletProcessor, registerProcessor, sampleRate */
if (typeof AudioWorkletProcessor === 'function' && typeof registerProcessor === 'function') {
	class CommonsNoiseGateProcessor extends AudioWorkletProcessor {
		constructor() {
			super()
			this._gate = new NoiseGate(sampleRate)
		}

		process(inputs, outputs) {
			const input = inputs[0]
			const output = outputs[0]
			if (!input || input.length === 0 || !output || output.length === 0) {
				return true
			}
			const channels = Math.min(input.length, output.length)
			this._gate.process(input.slice(0, channels), output.slice(0, channels))
			return true
		}
	}
	registerProcessor('commons-noise-gate', CommonsNoiseGateProcessor)
}

/**
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// 0076-mic-noise-gate. A conservative noise gate / click ducker on the LOCAL MICROPHONE track.
// The DSP lives in ../../noiseGate.js (pure, tested with plain node; the same file is the worklet module).

import BrowserStorage from '../../../services/BrowserStorage.js'
import { isScreeningRoom, onScreeningChange } from '../../screeningProfile.js'
import TrackSinkSource from './TrackSinkSource.js'

const PROCESSOR_NAME = 'commons-noise-gate'

/**
 * Whether the user's own noise-suppression setting is anything other than "Off".
 * Same storage keys the noise-suppression toggle (Advanced audio settings) writes:
 * Off = noiseSuppression 'false' + model 'none'; Basic = noiseSuppression true + model 'none';
 * Advanced = model 'rnnoise'.
 *
 * @return {boolean}
 */
export function noiseSuppressionIsOn() {
	const model = BrowserStorage.getItem('noiseSuppressionWithModel')
	if (model && model !== 'none') {
		return true
	}
	return BrowserStorage.getItem('noiseSuppression') !== 'false'
}

// One shared AudioContext + loaded worklet module for every gate instance.
let audioContext = null
let modulePromise = null
const consumers = new Set()

async function registerGate() {
	const consumer = Symbol('noise-gate-consumer')
	consumers.add(consumer)
	try {
		if (!audioContext) {
			audioContext = new AudioContext({ latencyHint: 'interactive' })
			modulePromise = audioContext.audioWorklet.addModule(new URL('../../noiseGate.js', import.meta.url).pathname)
		}
		await modulePromise
		if (audioContext.state === 'suspended') {
			await audioContext.resume()
		}
		return consumer
	} catch (error) {
		console.error('Error initializing the microphone noise gate:', error)
		consumers.delete(consumer)
		await destroyContext()
		return null
	}
}

async function unregisterGate(consumer) {
	if (!consumers.delete(consumer)) {
		return
	}
	if (consumers.size === 0) {
		await destroyContext()
	}
}

async function destroyContext() {
	const context = audioContext
	audioContext = null
	modulePromise = null
	try {
		await context?.close()
	} catch (error) {
		console.error(error)
	}
}

/**
 * Processor node that attenuates keyboard/mouse/desk transients and low-level background between phrases
 * on the microphone track.
 *
 * A single input track slot with the default id is accepted. A single output track slot with the default
 * id is provided. Whenever the gate is not active (disabled, noise suppression off, screening room, worklet
 * not ready or failed) the input track is passed through untouched.
 *
 *        -----------
 *       |           |
 *  ---> | NoiseGate | --->
 *       |           |
 *        -----------
 */
export default class NoiseGate extends TrackSinkSource {
	constructor() {
		super()

		this._addInputTrackSlot()
		this._addOutputTrackSlot()

		this._enabled = true
		this._audioEnabled = false
		this._stopTimer = null
		this._consumer = null
		this._registration = null
		this._source = null
		this._node = null
		this._destination = null
		this._outputStream = null

		this._offScreening = onScreeningChange(() => this._update())
	}

	/**
	 * Master switch (the gate additionally requires the user's noise suppression to be on).
	 *
	 * @param {boolean} enabled whether the gate may run
	 */
	setEnabled(enabled) {
		if (this._enabled === enabled) {
			return
		}
		this._enabled = enabled
		this._update()
	}

	_shouldProcess() {
		return this._enabled && noiseSuppressionIsOn() && !isScreeningRoom() && typeof AudioContext !== 'undefined'
	}

	_handleInputTrack(trackId, track) {
		this._update()
	}

	_handleInputTrackEnabled(trackId, enabled) {
		this._audioEnabled = enabled
		this._setOutputTrackEnabled('default', enabled)
	}

	_update() {
		if (this._shouldProcess()) {
			this._startEffect()
		} else {
			this._stopEffect()
		}
	}

	_startEffect() {
		if (this._stopTimer) {
			clearTimeout(this._stopTimer)
			this._stopTimer = null
		}

		const track = this.getInputTrack()
		this._audioEnabled = track?.enabled ?? false
		if (!track) {
			this._stopEffect()
			return
		}

		if (!this._consumer) {
			// While the worklet loads (or if it never does) the raw track is the output.
			if (!this._registration) {
				this._registration = registerGate().then((consumer) => {
					this._registration = null
					this._consumer = consumer
					if (consumer && this._shouldProcess()) {
						this._startEffect()
					} else {
						this._stopEffect()
					}
				})
			}
			this._setOutputTrack('default', track)
			return
		}

		this._teardownGraph()
		try {
			this._source = audioContext.createMediaStreamSource(new MediaStream([track]))
			this._node = new AudioWorkletNode(audioContext, PROCESSOR_NAME, {
				numberOfInputs: 1,
				numberOfOutputs: 1,
				outputChannelCount: [1],
				channelCount: 1,
				channelCountMode: 'explicit',
			})
			this._destination = audioContext.createMediaStreamDestination()
			this._source.connect(this._node)
			this._node.connect(this._destination)
		} catch (error) {
			console.error('Error starting the microphone noise gate:', error)
			this._teardownGraph()
			this._setOutputTrack('default', track)
			return
		}

		this._outputStream = this._destination.stream
		const processedTrack = this._outputStream.getAudioTracks()[0]
		if (!processedTrack) {
			this._teardownGraph()
			this._setOutputTrack('default', track)
			return
		}
		processedTrack.enabled = this._audioEnabled
		this._setOutputTrack('default', processedTrack)
	}

	_stopEffect() {
		if (!this._stopTimer && this._consumer) {
			this._stopTimer = setTimeout(async () => {
				if (this._consumer) {
					await unregisterGate(this._consumer)
					this._consumer = null
				}
				this._stopTimer = null
			}, 3_000)
		}

		const track = this.getInputTrack()
		this._setOutputTrack('default', track)
		this._teardownGraph()
	}

	_teardownGraph() {
		const stream = this._outputStream
		this._outputStream = null
		try {
			this._source?.disconnect()
			this._node?.disconnect()
			this._destination?.disconnect()
		} catch (error) {
			console.error(error)
		}
		this._source = null
		this._node = null
		this._destination = null
		stream?.getTracks().forEach((track) => {
			this._disableRemoveTrackWhenEnded(track)
			track.stop()
		})
	}
}

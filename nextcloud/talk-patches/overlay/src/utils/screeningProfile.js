/**
 * Commons 0046: screening performance profile.
 *
 * In a room listed in the spreed app config `commons_screening_rooms` (the server sets `commonsScreening` on
 * the room payload), a screen share is treated as a film screening:
 *
 *  - sender (the person sharing): the capture asks for 1080p at 30 fps with the tab or system audio,
 *    the video track is hinted as `motion` (keep the frame rate, give up resolution first) and the
 *    audio track as `music`; the screen publisher's video sender gets the HPB's screen cap as its
 *    maxBitrate (Chrome otherwise caps a single 1080p stream at about 2.5 Mbit/s), 30 fps and high
 *    priority; its Opus audio is negotiated stereo at 128 kbit/s instead of mono at about 32 kbit/s.
 *  - every participant, while any screen share runs: received cameras drop to the low simulcast layer
 *    at the middle frame rate, and sent cameras are capped at the LOW capture quality, so the share
 *    keeps the bandwidth and the CPU. The screen itself is a single (non-simulcast) stream, so there
 *    is no layer to step down; 0031/0045's governor never sees it.
 *  - viewers: the screen's Opus audio is decoded in stereo.
 *
 * Everything else in Talk is unchanged, and outside screening rooms every function here returns its
 * input. No imports on purpose: the logic is unit-tested in plain Node.
 */

export const SCREENING = Object.freeze({
	// Used when the signaling server does not advertise its screen cap (it normally does, in the
	// room join response: room.bandwidth.maxscreenbitrate). Matches the HPB's 6 Mbit/s cap.
	videoMaxBitrateDefault: 6000000,
	// Never ask for more than this, whatever the server advertises, and never less than the floor.
	videoMaxBitrateCeiling: 12000000,
	videoMaxBitrateFloor: 1500000,
	maxFramerate: 30,
	width: 1920,
	height: 1080,
	audioMaxBitrate: 128000,
})

const state = { token: null, on: false, advertisedScreenBitrate: 0 }
const listeners = new Set()

/**
 * @param {object|null|undefined} conversation room payload from the store
 * @return {boolean}
 */
export function isScreeningConversation(conversation) {
	return conversation?.commonsScreening === true
}

/**
 * Records whether the call being joined (or shown) is in a screening room.
 *
 * @param {string|null} token room token
 * @param {boolean} on screening room or not
 */
export function setScreeningRoom(token, on) {
	const next = Boolean(on)
	const changed = state.token !== token || state.on !== next
	state.token = token || null
	state.on = next
	if (changed) {
		listeners.forEach((cb) => {
			try {
				cb(next)
			} catch (e) {
				// a listener must never break the call
			}
		})
	}
}

/** @return {boolean} the current call is in a screening room */
export function isScreeningRoom() {
	return state.on
}

/**
 * @param {(on:boolean) => void} cb called when the screening flag changes
 * @return {() => void} unsubscribe
 */
export function onScreeningChange(cb) {
	listeners.add(cb)
	return () => listeners.delete(cb)
}

/**
 * @param {number|undefined} bits the signaling server's advertised screen cap (bits/s)
 */
export function setAdvertisedScreenBitrate(bits) {
	state.advertisedScreenBitrate = Number.isFinite(bits) && bits > 0 ? bits : 0
}

/**
 * The maxBitrate to ask of the screen's video sender. Janus enforces the HPB cap anyway (REMB); this
 * only lifts the browser's own default cap up to it.
 *
 * @param {number} [advertised] bits/s, 0 or missing when unknown
 * @return {number}
 */
export function screenVideoMaxBitrate(advertised = state.advertisedScreenBitrate) {
	const wanted = advertised > 0 ? advertised : SCREENING.videoMaxBitrateDefault
	return Math.max(SCREENING.videoMaxBitrateFloor, Math.min(SCREENING.videoMaxBitrateCeiling, Math.floor(wanted)))
}

/**
 * getDisplayMedia options for a screening share. Only `ideal`/`max` constraints: getDisplayMedia
 * rejects `min` and `exact` with a TypeError. Audio keeps the echo canceller, noise suppression and
 * gain control off (upstream already does) and asks for stereo.
 *
 * @param {object} base the options Talk would use
 * @param {boolean} screening screening room
 * @return {object}
 */
export function displayMediaOptions(base, screening) {
	if (!screening) {
		return base
	}
	const baseAudio = base.audio && typeof base.audio === 'object' ? base.audio : {}
	return {
		...base,
		video: {
			width: { ideal: SCREENING.width, max: SCREENING.width },
			height: { ideal: SCREENING.height, max: SCREENING.height },
			frameRate: { ideal: SCREENING.maxFramerate, max: SCREENING.maxFramerate },
		},
		audio: {
			...baseAudio,
			echoCancellation: false,
			autoGainControl: false,
			noiseSuppression: false,
			channelCount: { ideal: 2 },
			sampleRate: { ideal: 48000 },
		},
		// Offer "share system audio" when a whole screen is picked (Windows, ChromeOS).
		systemAudio: 'include',
		// Let the sharer switch the shared tab without stopping the share.
		surfaceSwitching: 'include',
		// Sharing the Talk tab itself would only show the call to itself.
		selfBrowserSurface: 'exclude',
	}
}

/**
 * Content hints on the captured tracks: a film is motion, its sound is music.
 *
 * @param {{getVideoTracks:Function, getAudioTracks:Function}} stream captured stream
 * @param {boolean} screening screening room
 * @return {{video:string|null, audio:string|null}} the hints that were set
 */
export function applyScreenTrackHints(stream, screening) {
	const set = { video: null, audio: null }
	if (!screening || !stream) {
		return set
	}
	for (const track of stream.getVideoTracks()) {
		if ('contentHint' in track) {
			track.contentHint = 'motion'
			set.video = 'motion'
		}
	}
	for (const track of stream.getAudioTracks()) {
		if ('contentHint' in track) {
			track.contentHint = 'music'
			set.audio = 'music'
		}
	}
	return set
}

/**
 * New sender parameters for a screen publisher track. Returns null when nothing should change.
 *
 * @param {object} params sender.getParameters()
 * @param {'audio'|'video'} kind track kind
 * @param {number} videoMaxBitrate bits/s
 * @return {object|null}
 */
export function screenSenderParameters(params, kind, videoMaxBitrate) {
	if (!params || !Array.isArray(params.encodings) || params.encodings.length === 0) {
		return null
	}
	const encodings = params.encodings.map((encoding) => ({ ...encoding }))
	const first = encodings[0]
	first.priority = 'high'
	first.networkPriority = 'high'
	if (kind === 'video') {
		first.maxBitrate = videoMaxBitrate
		first.maxFramerate = SCREENING.maxFramerate
	} else if (kind === 'audio') {
		first.maxBitrate = SCREENING.audioMaxBitrate
	} else {
		return null
	}
	return { ...params, encodings }
}

/**
 * Applies the screening parameters to every sender of the screen publisher. Best effort: a browser that
 * refuses a field keeps its defaults. `degradationPreference` is set separately, so a browser that
 * rejects it still gets the bitrate.
 *
 * @param {RTCPeerConnection} pc the screen publisher connection
 * @param {number} videoMaxBitrate bits/s
 * @return {Promise<string[]>} kinds that were updated
 */
export async function applyScreenSenderParameters(pc, videoMaxBitrate) {
	const done = []
	for (const sender of pc.getSenders()) {
		const kind = sender.track?.kind
		if (!kind) {
			continue
		}
		try {
			const next = screenSenderParameters(sender.getParameters(), kind, videoMaxBitrate)
			if (!next) {
				continue
			}
			await sender.setParameters(next)
			done.push(kind)
		} catch (e) {
			console.warn('[Commons] screening: could not set ' + kind + ' sender parameters', e)
			continue
		}
		if (kind === 'video') {
			try {
				const params = sender.getParameters()
				// Feature-detect: only browsers that report the field in getParameters (Chromium) get it.
				// Firefox does not, so it keeps its own defaults and no unknown member is sent.
				if (!('degradationPreference' in params)) {
					continue
				}
				params.degradationPreference = 'maintain-framerate'
				await sender.setParameters(params)
			} catch (e) {
				// The motion content hint already implies it in Chrome.
			}
		}
	}
	return done
}

/**
 * Adds (or overrides) Opus fmtp parameters in an SDP. Other codecs and lines are untouched; an Opus
 * payload without an fmtp line gets one. Idempotent.
 *
 * @param {string} sdp session description
 * @param {Record<string, string|number>} extra e.g. { stereo: 1, 'sprop-stereo': 1 }
 * @return {string}
 */
export function mungeOpusFmtp(sdp, extra) {
	if (typeof sdp !== 'string' || !sdp) {
		return sdp
	}
	const eol = sdp.includes('\r\n') ? '\r\n' : '\n'
	const lines = sdp.split(eol)
	const opusPts = new Set()
	for (const line of lines) {
		const m = /^a=rtpmap:(\d+) opus\/48000/i.exec(line)
		if (m) {
			opusPts.add(m[1])
		}
	}
	if (!opusPts.size) {
		return sdp
	}
	const seen = new Set()
	const out = []
	for (const line of lines) {
		const m = /^a=fmtp:(\d+) (.*)$/.exec(line)
		if (m && opusPts.has(m[1])) {
			seen.add(m[1])
			out.push('a=fmtp:' + m[1] + ' ' + mergeFmtp(m[2], extra))
			continue
		}
		out.push(line)
	}
	// Opus payloads with no fmtp line: add one right after their rtpmap.
	const result = []
	for (const line of out) {
		result.push(line)
		const m = /^a=rtpmap:(\d+) opus\/48000/i.exec(line)
		if (m && !seen.has(m[1])) {
			result.push('a=fmtp:' + m[1] + ' ' + mergeFmtp('', extra))
		}
	}
	return result.join(eol)
}

/**
 * @param {string} existing "a=1;b=2"
 * @param {Record<string, string|number>} extra overrides
 * @return {string}
 */
function mergeFmtp(existing, extra) {
	const params = new Map()
	for (const part of existing.split(';')) {
		const trimmed = part.trim()
		if (!trimmed) {
			continue
		}
		const eq = trimmed.indexOf('=')
		if (eq === -1) {
			params.set(trimmed, null)
		} else {
			params.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
		}
	}
	for (const [key, value] of Object.entries(extra)) {
		params.set(key, String(value))
	}
	return [...params].map(([k, v]) => (v === null ? k : k + '=' + v)).join(';')
}

/** The publisher's offer: Janus marks a publisher stereo when its offer says stereo=1. */
export const PUBLISHER_OFFER_OPUS = Object.freeze({ stereo: 1, 'sprop-stereo': 1 })
/** The SFU's answer to the publisher: tells the browser it may send stereo at 128 kbit/s. */
export const PUBLISHER_ANSWER_OPUS = Object.freeze({ stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: SCREENING.audioMaxBitrate })
/** A viewer's answer for a screen: decode in stereo instead of downmixing to mono. */
export const SUBSCRIBER_ANSWER_OPUS = Object.freeze({ stereo: 1 })

/**
 * Which SDP munging a peer needs, if any.
 *
 * @param {{type:string, sharemyscreen:boolean}} peer simplewebrtc Peer
 * @param {'offer'|'remoteAnswer'|'answer'} step negotiation step
 * @param {boolean} screening screening room
 * @return {Record<string, string|number>|null}
 */
export function opusMungeFor(peer, step, screening) {
	if (!screening || !peer || peer.type !== 'screen') {
		return null
	}
	if (peer.sharemyscreen) {
		if (step === 'offer') {
			return PUBLISHER_OFFER_OPUS
		}
		if (step === 'remoteAnswer') {
			return PUBLISHER_ANSWER_OPUS
		}
		return null
	}
	return step === 'answer' ? SUBSCRIBER_ANSWER_OPUS : null
}

/**
 * Received camera layers while a screening share runs: low spatial, middle temporal. Otherwise the
 * governor's choice stands.
 *
 * @param {{spatial:number, temporal:number}} chosen what 0031/0045 would request
 * @param {boolean} screeningShareActive screening room and a screen share is running
 * @param {{LOW:number, MEDIUM:number, HIGH:number}} layers SIMULCAST
 * @return {{spatial:number, temporal:number}}
 */
export function cameraLayersDuringScreening(chosen, screeningShareActive, layers) {
	if (!screeningShareActive) {
		return chosen
	}
	return { spatial: layers.LOW, temporal: Math.min(chosen.temporal, layers.MEDIUM) }
}

/**
 * Sent camera capture quality while a screening share runs: never above `cap` (QUALITY.LOW), even
 * while speaking.
 *
 * @param {number} quality what SentVideoQualityThrottler chose
 * @param {boolean} screeningShareActive screening room and a screen share is running
 * @param {number} cap QUALITY.LOW
 * @return {number}
 */
export function cappedSentCameraQuality(quality, screeningShareActive, cap) {
	return screeningShareActive ? Math.min(quality, cap) : quality
}

/**
 * The sharer's microphone is on while the shared tab or screen carries sound: the film would also reach
 * the call through the speakers and the mic, late and twice (the browser's echo canceller does not see
 * another tab's audio), and the captions would transcribe it.
 *
 * @param {{screening:boolean, shareHasAudio:boolean, micEnabled:boolean}} s state
 * @return {boolean}
 */
export function micDuplicationRisk({ screening, shareHasAudio, micEnabled }) {
	return Boolean(screening && shareHasAudio && micEnabled)
}

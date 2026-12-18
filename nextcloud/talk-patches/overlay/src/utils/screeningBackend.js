/**
 * Commons 0064: screening backend, the pure parts.
 *
 * The `commons-screening` service plays a pre-encoded film into the call as the screen share of its service
 * account (user id `commons-screening` by default; the room payload `commonsScreeningBackend.serviceUid` says
 * which). Viewers treat that screen as a screening in any room (stereo decode, cameras yield; see
 * screeningProfile.js) and choose its simulcast layer themselves, because Janus does not switch layers on
 * its own. The admin dialog (components/CommonsScreening) uses the formatting helpers below.
 *
 * No imports on purpose: unit-tested in plain Node (tests/screening-backend.test.mjs).
 */

export const DEFAULT_SERVICE_UID = 'commons-screening'

// ------------------------------------------------------------------ who is the screening publisher

const registry = { uid: DEFAULT_SERVICE_UID, sessions: new Map() }

/**
 * @param {string|null|undefined} uid user id of the screening service account
 */
export function setScreeningServiceUid(uid) {
	registry.uid = typeof uid === 'string' && uid !== '' ? uid : DEFAULT_SERVICE_UID
}

/** @return {string} */
export function screeningServiceUid() {
	return registry.uid
}

/**
 * Remembers which user a signaling session belongs to (fed from webrtc.js usersInCallChanged), so a
 * screen offer can be recognised before its participant model has a stream.
 *
 * @param {string} sessionId signaling session id
 * @param {string|null|undefined} userId Nextcloud user id, null for guests
 */
export function noteSessionUser(sessionId, userId) {
	if (!sessionId) {
		return
	}
	if (userId) {
		registry.sessions.set(sessionId, userId)
	} else {
		registry.sessions.delete(sessionId)
	}
}

/** @param {string} sessionId signaling session id */
export function forgetSession(sessionId) {
	registry.sessions.delete(sessionId)
}

/**
 * @param {string|null|undefined} userId user id
 * @return {boolean}
 */
export function isScreeningPublisherUid(userId) {
	return typeof userId === 'string' && userId !== '' && userId === registry.uid
}

/**
 * A remote screen (not our own share) published by the screening service account.
 *
 * @param {{id:string, type:string, sharemyscreen?:boolean}|null|undefined} peer simplewebrtc Peer
 * @return {boolean}
 */
export function isScreeningPublisherScreenPeer(peer) {
	return Boolean(peer && peer.type === 'screen' && !peer.sharemyscreen && isScreeningPublisherUid(registry.sessions.get(peer.id)))
}

/**
 * @param {Array<{attributes:{userId?:string, screen?:object|null}}>} models call participant models with a screen
 * @return {boolean} one of them is the screening service account
 */
export function hasScreeningPublisherScreen(models) {
	return (models || []).some((m) => m?.attributes?.screen && isScreeningPublisherUid(m.attributes.userId))
}

// ------------------------------------------------------------------ receive-side layer governor

export const GOVERNOR = Object.freeze({
	sampleMs: 2000,
	// loss is judged over this many samples (4 s)
	windowSamples: 2,
	maxLossFraction: 0.04,
	// dropped frames above this fraction of handled frames in the window
	maxDropFraction: 0.05,
	// clean time before stepping up one layer
	stepUpAfterMs: 20000,
	// after a switch, ignore this many samples (Janus waits for the next keyframe, up to one GOP)
	settleSamples: 2,
	smallViewportWidth: 900,
})

/**
 * First layer for a viewer: the top (2) unless the viewport is phone-sized.
 *
 * @param {number} viewportWidth CSS pixels
 * @return {0|1|2}
 */
export function initialScreenLayer(viewportWidth) {
	return Number.isFinite(viewportWidth) && viewportWidth > 0 && viewportWidth < GOVERNOR.smallViewportWidth ? 1 : 2
}

/**
 * Folds one getStats() report of the screen's peer connection into a per-interval delta.
 *
 * @param {Iterable<object>|Map<string,object>} report RTCStatsReport (or its values)
 * @param {Map<string, object>} memory previous totals per stats id (mutated)
 * @return {{lost:number, received:number, dropped:number, decoded:number, freezes:number, width:number|null}|null} null without a video inbound-rtp
 */
export function screenStatsDelta(report, memory) {
	const values = typeof report?.values === 'function' ? report.values() : report
	let found = false
	const sum = { lost: 0, received: 0, dropped: 0, decoded: 0, freezes: 0, width: null }
	for (const s of values || []) {
		if (s?.type !== 'inbound-rtp' || (s.kind ?? s.mediaType) !== 'video') {
			continue
		}
		found = true
		const now = {
			lost: Math.max(0, s.packetsLost ?? 0),
			received: s.packetsReceived ?? 0,
			dropped: s.framesDropped ?? 0,
			decoded: s.framesDecoded ?? 0,
			freezes: s.freezeCount ?? 0,
		}
		const before = memory.get(s.id)
		memory.set(s.id, now)
		if (s.frameWidth) {
			sum.width = s.frameWidth
		}
		if (!before) {
			continue
		}
		for (const k of ['lost', 'received', 'dropped', 'decoded', 'freezes']) {
			// counters can reset on renegotiation: a negative delta counts as zero
			sum[k] += Math.max(0, now[k] - before[k])
		}
	}
	return found ? sum : null
}

/**
 * Receive-side simulcast governor for the screening screen: one layer down on sustained trouble, one
 * up after a clean stretch, never above maxLayer.
 *
 * @param {{startLayer?:number, maxLayer?:number, now?:number}} [options] options
 * @return {{readonly layer:number, ingest:(sample:object|null, now:number) => ({layer:number, reason:string}|null)}}
 */
export function createScreenLayerGovernor({ startLayer = 2, maxLayer = 2, now = 0 } = {}) {
	const top = Math.max(0, Math.min(2, maxLayer))
	let layer = Math.max(0, Math.min(top, startLayer))
	let settle = 0
	let cleanSince = now
	const recent = []

	return {
		get layer() {
			return layer
		},
		ingest(sample, at) {
			if (!sample) {
				return null
			}
			if (settle > 0) {
				settle--
				recent.length = 0
				cleanSince = at
				return null
			}
			recent.push(sample)
			if (recent.length > GOVERNOR.windowSamples) {
				recent.shift()
			}
			const total = recent.reduce((acc, s) => ({
				lost: acc.lost + s.lost,
				received: acc.received + s.received,
				dropped: acc.dropped + s.dropped,
				decoded: acc.decoded + s.decoded,
				freezes: acc.freezes + s.freezes,
			}), { lost: 0, received: 0, dropped: 0, decoded: 0, freezes: 0 })
			const packets = total.lost + total.received
			const lossy = recent.length >= GOVERNOR.windowSamples && packets > 0 && total.lost / packets > GOVERNOR.maxLossFraction
			const frozen = sample.freezes > 0
			const handled = total.decoded + total.dropped
			const dropping = recent.length >= GOVERNOR.windowSamples && handled > 0 && total.dropped / handled > GOVERNOR.maxDropFraction
			if (lossy || frozen || dropping) {
				cleanSince = at
				if (layer > 0) {
					layer--
					settle = GOVERNOR.settleSamples
					recent.length = 0
					return { layer, reason: lossy ? 'loss' : (frozen ? 'freeze' : 'dropped-frames') }
				}
				return null
			}
			if (layer < top && at - cleanSince >= GOVERNOR.stepUpAfterMs) {
				layer++
				settle = GOVERNOR.settleSamples
				recent.length = 0
				cleanSince = at
				return { layer, reason: 'clean' }
			}
			return null
		},
	}
}

// ------------------------------------------------------------------ admin dialog helpers

/**
 * @param {number|null|undefined} progress 0..1
 * @return {number} whole percent 0..100
 */
export function progressPercent(progress) {
	if (!Number.isFinite(progress)) {
		return 0
	}
	return Math.max(0, Math.min(100, Math.floor(progress * 100)))
}

/**
 * Plain-words estimate of the time left.
 *
 * @param {number|null|undefined} seconds ETA from the service; null/negative = unknown
 * @return {string}
 */
export function formatEta(seconds) {
	if (!Number.isFinite(seconds) || seconds < 0) {
		return 'Working out how long this takes…'
	}
	if (seconds < 60) {
		return 'Less than a minute left'
	}
	const minutes = Math.round(seconds / 60)
	if (minutes < 60) {
		return minutes === 1 ? 'About 1 minute left' : `About ${minutes} minutes left`
	}
	const h = Math.floor(minutes / 60)
	const m = minutes % 60
	const hours = h === 1 ? '1 hour' : `${h} hours`
	return m === 0 ? `About ${hours} left` : `About ${hours} ${m} min left`
}

/**
 * @param {number|null|undefined} seconds position
 * @return {string} m:ss or h:mm:ss
 */
export function formatClock(seconds) {
	const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
	const h = Math.floor(s / 3600)
	const m = Math.floor((s % 3600) / 60)
	const sec = String(s % 60).padStart(2, '0')
	return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/**
 * Seeking lands on the keyframe at or before the wanted time (the film is pre-encoded).
 *
 * @param {number} seconds wanted position
 * @param {number} step seconds between keyframes (seekStepSeconds)
 * @param {number} duration film length
 * @return {number}
 */
export function snapSeek(seconds, step, duration) {
	const last = Number.isFinite(duration) && duration > 0 ? duration : 0
	let s = Number.isFinite(seconds) ? Math.max(0, Math.min(seconds, last)) : 0
	if (Number.isFinite(step) && step > 0) {
		s = Math.floor(s / step + 1e-9) * step
		// never land exactly on the end, which would stop the film at once
		if (last > 0 && s >= last) {
			s = Math.max(0, (Math.ceil(last / step) - 1) * step)
		}
	}
	return Math.round(s * 1000) / 1000
}

export const METER_FLOOR_DB = -60

/**
 * dBFS to a 0..1 bar length (linear in dB from -60 dB to 0 dB).
 *
 * @param {number|null|undefined} db peak level in dBFS
 * @return {number}
 */
export function meterFraction(db) {
	if (!Number.isFinite(db)) {
		return 0
	}
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB))
}

/**
 * Which of the 100 ms `levelsAhead` entries is playing now.
 *
 * @param {Array<[number, number]>|null|undefined} levelsAhead from the last status poll
 * @param {number} elapsedMs since that poll
 * @return {{left:number, right:number}} bar fractions 0..1
 */
export function levelAt(levelsAhead, elapsedMs) {
	if (!Array.isArray(levelsAhead) || levelsAhead.length === 0) {
		return { left: 0, right: 0 }
	}
	const i = Math.max(0, Math.min(levelsAhead.length - 1, Math.floor((elapsedMs > 0 ? elapsedMs : 0) / 100)))
	const [l, r] = levelsAhead[i] || []
	return { left: meterFraction(l), right: meterFraction(r) }
}

export const ERROR_TEXT = Object.freeze({
	unsupported_file: 'This file cannot be screened. Pick a video file (for example MP4, MKV, MOV or WebM).',
	encode_failed: 'Preparing the film failed. Try again, or pick another copy of the film.',
	no_active_call: 'Start the call first, then screen the film.',
	publisher_lost: 'The film lost its connection to the call. It is reconnecting by itself.',
	join_failed: 'The film could not join the call. Try again in a moment.',
	file_not_found: 'That file could not be found, or you cannot open it.',
	not_allowed: 'Only admins and moderators of this conversation can screen a film.',
	not_screening_room: 'Film screening is not switched on for this conversation.',
	unsupported_room: 'Films can be screened in group and public conversations only.',
	not_configured: 'Film screening is not set up on this server.',
	service_account_missing: 'The screening account does not exist yet. Ask the server admin to create it.',
	service_account_not_allowed: 'The screening account is not allowed to share its screen in this conversation.',
	busy: 'Another film is already being screened in this conversation.',
	not_found: 'That film or screening was not found. Pick the file again.',
	backend_unreachable: 'The screening service is not answering. Try again in a minute.',
	backend_error: 'The screening service had a problem. Try again in a minute.',
})

/**
 * @param {{code?:string, message?:string}|null|undefined} error from the API
 * @return {string} message for a non-technical admin
 */
export function errorText(error) {
	if (!error) {
		return ''
	}
	return ERROR_TEXT[error.code] || error.message || 'Something went wrong. Try again.'
}

export const STATE_TEXT = Object.freeze({
	downloading: 'Fetching the file…',
	queued: 'Waiting to start preparing…',
	encoding: 'Preparing the film…',
	ready: 'Ready',
	failed: 'Preparing failed',
	joining: 'Joining the call…',
	countdown: 'Starting…',
	playing: 'Playing',
	paused: 'Paused',
	ended: 'The film has ended',
	stopped: 'Stopped',
	reconnecting: 'Reconnecting…',
	error: 'Stopped by an error',
})

/** Screening states in which the film is in the call (controls shown). */
export const LIVE_STATES = Object.freeze(['countdown', 'playing', 'paused', 'reconnecting'])

/**
 * @param {string} state screening state
 * @return {boolean} the dialog should keep polling
 */
export function isActiveScreening(state) {
	return ['joining', 'ready', ...LIVE_STATES].includes(state)
}

/**
 * Countdown text for the admin.
 *
 * @param {number} secondsLeft whole seconds
 * @return {string}
 */
export function countdownText(secondsLeft) {
	const s = Math.max(0, Math.ceil(secondsLeft))
	return s > 0 ? `Starting in ${s}…` : 'Starting…'
}

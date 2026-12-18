/**
 * Commons 0087: Zoom-style raised-hand queue.
 *
 * Talk keeps raised hands in the participants store keyed by Nextcloud session id ({ state, timestamp }).
 * This turns them into an ordered queue (first raised, first in line), one entry per participant even when
 * they are in the call from more than one session, and decides whether a "lower hand" request from a
 * moderator applies to this client. Pure ESM, no imports.
 */

// Control-message action; travels in a signaling "control" message, which the HPB only accepts from
// sessions allowed to control the call (moderators).
export const COMMONS_LOWER_HAND_ACTION = 'commonsLowerHand'

// PARTICIPANT.TYPE: OWNER 1, MODERATOR 2, GUEST_MODERATOR 6
const MODERATOR_TYPES = [1, 2, 6]

/**
 * @param {number|undefined} participantType participant type
 * @return {boolean}
 */
export function isModeratorType(participantType) {
	return MODERATOR_TYPES.includes(participantType)
}

/**
 * @param {Record<string, {state: boolean, timestamp?: number}>} raisedHands store's participantRaisedHandList
 * @param {Array<object>} participants store's participantsList(token)
 * @param {string|null} selfSessionId this client's Nextcloud session id
 * @return {Array<{key: string, displayName: string, timestamp: number, sessionIds: string[], isSelf: boolean, position: number}>}
 */
export function buildHandQueue(raisedHands, participants, selfSessionId) {
	const bySession = new Map()
	for (const participant of participants ?? []) {
		for (const sessionId of participant.sessionIds ?? []) {
			bySession.set(sessionId, participant)
		}
	}

	const entries = new Map()
	for (const [sessionId, hand] of Object.entries(raisedHands ?? {})) {
		if (!hand?.state) {
			continue
		}
		const participant = bySession.get(sessionId)
		const key = participant
			? (participant.attendeeId ? `a${participant.attendeeId}` : `${participant.actorType}/${participant.actorId}`)
			: `s${sessionId}`
		const timestamp = Number.isFinite(hand.timestamp) ? hand.timestamp : Number.MAX_SAFE_INTEGER
		const entry = entries.get(key)
		if (entry) {
			entry.timestamp = Math.min(entry.timestamp, timestamp)
			entry.sessionIds.push(sessionId)
			entry.isSelf = entry.isSelf || sessionId === selfSessionId
			continue
		}
		entries.set(key, {
			key,
			displayName: participant?.displayName ?? '',
			timestamp,
			sessionIds: [sessionId],
			isSelf: sessionId === selfSessionId,
		})
	}

	return [...entries.values()]
		.sort((a, b) => (a.timestamp - b.timestamp) || a.displayName.localeCompare(b.displayName))
		.map((entry, index) => ({ ...entry, position: index + 1 }))
}

/**
 * Whole minutes waited, never negative (a sender's clock can run ahead of ours).
 *
 * @param {number} timestamp when the hand went up (ms)
 * @param {number} now current time (ms)
 * @return {number}
 */
export function minutesWaiting(timestamp, now) {
	if (!Number.isFinite(timestamp) || timestamp >= Number.MAX_SAFE_INTEGER) {
		return 0
	}
	return Math.max(0, Math.floor((now - timestamp) / 60000))
}

/**
 * Whether this client should lower its own hand for a received "lower hand" control message.
 *
 * @param {object} args arguments
 * @param {object} args.payload control payload ({ action, sessionIds? }); no sessionIds means everyone
 * @param {object|undefined} args.sender the sender's participant entry, if known
 * @param {string|null} args.selfSessionId this client's Nextcloud session id
 * @param {boolean} args.handRaised whether this client's hand is up
 * @return {boolean}
 */
export function shouldObeyLowerHand({ payload, sender, selfSessionId, handRaised }) {
	if (!handRaised || payload?.action !== COMMONS_LOWER_HAND_ACTION) {
		return false
	}
	// The HPB already refuses control messages from non-moderators; checked again for the internal signaling.
	if (!sender || !isModeratorType(sender.participantType)) {
		return false
	}
	if (!Array.isArray(payload.sessionIds)) {
		return true
	}
	return selfSessionId !== null && payload.sessionIds.includes(selfSessionId)
}

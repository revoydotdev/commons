/**
 * Commons 0084: a participant whose signalling connection drops (a phone switching apps or locking the
 * screen) stays listed for a grace period after we last saw them present, so they do not flicker out of
 * and back into the Participants list. A participant never seen present in this page's lifetime gets no
 * grace, so a fresh page load hides old departed guests exactly as before. Pure ESM, no imports.
 */

export const DEPARTED_GRACE_MS = 120000

/**
 * @param {object} participant
 * @return {string} stable key for the participant
 */
function participantKey(participant) {
	if (participant.attendeeId) {
		return String(participant.attendeeId)
	}
	return `${participant.actorType}/${participant.actorId}`
}

/**
 * @param {object} participant
 * @return {boolean} true when the participant has a live session or is in the call
 */
function isPresent(participant) {
	return participant.sessionIds?.length > 0 || !!participant.inCall
}

/**
 * @param {{ graceMs?: number, now?: () => number }} [options]
 * @return {{ observe: (list: object[]) => void, isWithinGrace: (participant: object) => boolean }}
 */
export function createPresenceTracker({ graceMs = DEPARTED_GRACE_MS, now = () => Date.now() } = {}) {
	const lastSeen = new Map()

	return {
		/**
		 * Record the time of every participant that is present right now.
		 *
		 * @param {object[]} list participants from the store
		 */
		observe(list) {
			const at = now()
			for (const participant of list ?? []) {
				if (isPresent(participant)) {
					lastSeen.set(participantKey(participant), at)
				}
			}
		},

		/**
		 * @param {object} participant
		 * @return {boolean} true when the participant was present less than graceMs ago
		 */
		isWithinGrace(participant) {
			const seen = lastSeen.get(participantKey(participant))
			if (seen === undefined) {
				return false
			}
			return now() - seen <= graceMs
		},
	}
}

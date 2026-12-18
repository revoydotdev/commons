/**
 * Commons 0048: in a public (link) room the Participants list shows a logged-in member only while that
 * member is connected or in the call. Group, private and one-to-one rooms keep the full member list.
 * Pure ESM, no imports.
 */

export const PUBLIC_ROOM_TYPE = 3
export const USERS_ACTOR_TYPE = 'users'

/**
 * @param {object|undefined} conversation store object for the current token
 * @param {object} participant
 * @param {{ actorId?: string|null, sessionId?: string|null }} [self] the viewer
 * @return {boolean} true when the participant should be hidden
 */
export function isDepartedPublicMember(conversation, participant, self = {}) {
	if (conversation?.type !== PUBLIC_ROOM_TYPE) {
		return false
	}
	if (participant?.actorType !== USERS_ACTOR_TYPE) {
		return false
	}
	if (participant.sessionIds?.length || participant.inCall) {
		return false
	}
	// the viewer is never hidden from their own list
	if (self.actorId && participant.actorId === self.actorId) {
		return false
	}
	if (self.sessionId && participant.sessionIds?.includes(self.sessionId)) {
		return false
	}
	return true
}

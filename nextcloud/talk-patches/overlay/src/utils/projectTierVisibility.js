/**
 * Commons project-room sidebar visibility. Pure ESM, no imports.
 *
 * In a project room the server tags the room payload with `commonsProjectRoom`
 * and each participant with `commonsTier` (admin|chair|active|observer|null).
 * Observers are hidden from the sidebar unless they are currently in the call.
 */

export const VISIBLE_TIERS = ['admin', 'chair', 'active']

/**
 * @param {object} [p] participant
 * @return {boolean}
 */
export function sidebarVisible(p) {
	return (p?.inCall ?? 0) !== 0 || VISIBLE_TIERS.includes(p?.commonsTier)
}

/**
 * @param {object|undefined} conversation store object for the current token, or undefined while loading
 * @param {Array} participants
 * @return {Array}
 */
export function filterSidebarParticipants(conversation, participants) {
	if (!conversation) {
		// nothing known yet for this token
		return []
	}
	if (conversation.commonsProjectRoom !== true) {
		// non-project room, or enforcement switch off
		return participants
	}
	// missing commonsTier => hidden unless in call
	return participants.filter(sidebarVisible)
}

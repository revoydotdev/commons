/**
 * Commons 0065: the Set Up a Meeting / Next Meeting buttons are available during a call too. In a
 * call they share the top bar with the call's own controls, so below this bar width they move into the
 * conversation "..." menu instead of wrapping or squeezing the call controls.
 *
 * No imports on purpose: the decision is unit-tested in plain Node (tests/in-call-meeting-buttons.test.mjs).
 */

// Measured against the in-call bar (call time, participants, event rooms, menu and the two meeting
// buttons, with labels on desktop). Below 720 CSS px the labelled buttons no longer fit beside them.
export const MEETING_BUTTONS_COLLAPSE_WIDTH = 720

/**
 * @param {boolean} inCall
 * @param {number} barWidth measured width of the top bar in CSS px (0 before the first measurement)
 * @return {boolean} true when the meeting buttons should live in the menu
 */
export function collapseMeetingButtons(inCall, barWidth) {
	return Boolean(inCall) && barWidth > 0 && barWidth < MEETING_BUTTONS_COLLAPSE_WIDTH
}

/** Event name on the Nextcloud event bus used by the conversation menu to drive the meeting dialog. */
export const MEETING_ACTION_EVENT = 'talk:commons-meeting-action'

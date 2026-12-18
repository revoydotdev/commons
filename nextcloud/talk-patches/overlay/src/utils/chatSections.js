/**
 * SPDX-FileCopyrightText: 2026 Commons
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Commons 0079/0080: the sidebar chat's collapsible sections, top to bottom: Participants, Shared items, Chat.
 *
 * - Open sections share the sidebar. The last open one fills what is left; the ones above it have a height the
 *   user sets by dragging the divide under them (saved per browser).
 * - Commons 0083: collapsing the last open section leaves all three headings collapsed at the top of the sidebar,
 *   which keeps its place and width and is otherwise empty. Only the sidebar's own arrow folds it (0080's black
 *   top-bar strip is gone).
 */

export const CHAT_SECTION_ORDER = Object.freeze(['people', 'shared', 'chat'])

const OPEN_KEY = Object.freeze({ people: 'peopleOpen', shared: 'sharedOpen', chat: 'chatOpen' })

export const CHAT_SECTIONS_DEFAULT = Object.freeze({ peopleOpen: false, sharedOpen: false, chatOpen: true })

export const SECTION_HEIGHT_DEFAULT = 240
export const SECTION_HEIGHT_MIN = 96
// Room kept for the section that fills (its heading plus a few rows), and for each section heading
export const SECTION_FILL_RESERVE = 160
export const SECTION_HEADING_HEIGHT = 44
const STORAGE_PREFIX = 'commons.chatSection.height.'

/**
 * @param {object} state the open flags
 * @param {string} section people | shared | chat
 * @return {boolean}
 */
export function isSectionOpen(state, section) {
	return !!state?.[OPEN_KEY[section]]
}

/**
 * The open flags after a section's heading is clicked. Any combination is allowed, including none open.
 *
 * @param {object} state the open flags
 * @param {string} section people | shared | chat
 * @return {{peopleOpen: boolean, sharedOpen: boolean, chatOpen: boolean}}
 */
export function toggleChatSection(state, section) {
	const next = {}
	for (const s of CHAT_SECTION_ORDER) {
		next[OPEN_KEY[s]] = s === section ? !isSectionOpen(state, s) : isSectionOpen(state, s)
	}
	return next
}

/**
 * The open section that fills the rest of the sidebar: the chat when it is open, otherwise the lowest open one.
 *
 * @param {object} state the open flags
 * @return {string|null}
 */
export function fillSection(state) {
	const open = CHAT_SECTION_ORDER.filter((s) => isSectionOpen(state, s))
	return open.length ? open[open.length - 1] : null
}

/**
 * Open sections that have their own (draggable) height: every open one above the filling one.
 *
 * @param {object} state the open flags
 * @return {string[]}
 */
export function sizedSections(state) {
	const fill = fillSection(state)
	return CHAT_SECTION_ORDER.filter((s) => s !== fill && isSectionOpen(state, s))
}

/**
 * The tallest a sized section may be, so the filling section and every heading keep their room.
 *
 * @param {number} available height of the area the sections share
 * @param {number} othersHeight heights of the other sized sections
 * @return {number}
 */
export function sectionMaxHeight(available, othersHeight = 0) {
	if (!Number.isFinite(available) || available <= 0) {
		return Number.POSITIVE_INFINITY
	}
	const max = available - othersHeight - SECTION_FILL_RESERVE - CHAT_SECTION_ORDER.length * SECTION_HEADING_HEIGHT
	return Math.max(SECTION_HEIGHT_MIN, Math.round(max))
}

/**
 * @param {number} requested height asked for
 * @param {number} max from sectionMaxHeight
 * @return {number}
 */
export function clampSectionHeight(requested, max = Number.POSITIVE_INFINITY) {
	const value = Number.isFinite(requested) ? requested : SECTION_HEIGHT_DEFAULT
	return Math.round(Math.min(Math.max(value, SECTION_HEIGHT_MIN), Math.max(SECTION_HEIGHT_MIN, max)))
}

/**
 * Keyboard resizing of a divide: arrows move 16 px (64 with Shift), Home/End go to the limits.
 *
 * @param {number} height current height
 * @param {string} key KeyboardEvent.key
 * @param {boolean} shift Shift held
 * @param {number} max from sectionMaxHeight
 * @return {number|null} the new height, or null for other keys
 */
export function nextSectionHeight(height, key, shift, max) {
	const step = shift ? 64 : 16
	switch (key) {
	case 'ArrowUp':
		return clampSectionHeight(height - step, max)
	case 'ArrowDown':
		return clampSectionHeight(height + step, max)
	case 'Home':
		return SECTION_HEIGHT_MIN
	case 'End':
		return clampSectionHeight(max, max)
	default:
		return null
	}
}

/**
 * @param {Storage|undefined} storage localStorage
 * @return {{people: number, shared: number}}
 */
export function readSectionHeights(storage) {
	const read = (section) => {
		try {
			const value = Number.parseInt(storage?.getItem(STORAGE_PREFIX + section) ?? '', 10)
			return Number.isFinite(value) ? clampSectionHeight(value) : SECTION_HEIGHT_DEFAULT
		} catch {
			return SECTION_HEIGHT_DEFAULT
		}
	}
	return { people: read('people'), shared: read('shared') }
}

/**
 * @param {Storage|undefined} storage localStorage
 * @param {string} section people | shared
 * @param {number} height the new height
 */
export function writeSectionHeight(storage, section, height) {
	try {
		storage?.setItem(STORAGE_PREFIX + section, String(Math.round(height)))
	} catch {
		// private mode or full storage: the height still applies for this page
	}
}

/**
 * SPDX-FileCopyrightText: 2026 Plinth
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { reactive } from 'vue'
import {
	CHAT_SECTIONS_DEFAULT,
	readSectionHeights,
	toggleChatSection,
	writeSectionHeight,
} from '../utils/chatSections.js'

/**
 * Plinth 0079/0080: one shared state for the sidebar chat's sections (see utils/chatSections.js), so the
 * drawer and ChatView (messages and composer) agree.
 */
const state = reactive({
	...CHAT_SECTIONS_DEFAULT,
	heights: readSectionHeights(typeof window !== 'undefined' ? window.localStorage : undefined),
})

/**
 * @return {object} the shared reactive state
 */
export function usePlinthChatSections() {
	return state
}

/**
 * @param {object} next open flags
 */
function applyOpen(next) {
	state.peopleOpen = next.peopleOpen
	state.sharedOpen = next.sharedOpen
	state.chatOpen = next.chatOpen
}

/**
 * A section heading was clicked. Collapsing the last open one leaves the sidebar in place with every section
 * collapsed (Plinth 0083).
 *
 * @param {string} section people | shared | chat
 */
export function togglePlinthChatSection(section) {
	applyOpen(toggleChatSection(state, section))
}

/**
 * Opens a section, leaving the others as they are.
 *
 * @param {string} section people | shared | chat
 */
export function openPlinthChatSection(section) {
	if (section === 'people') {
		state.peopleOpen = true
	} else if (section === 'shared') {
		state.sharedOpen = true
	} else {
		state.chatOpen = true
	}
}

export function resetPlinthChatSections() {
	applyOpen(CHAT_SECTIONS_DEFAULT)
}

/**
 * @param {string} section people | shared
 * @param {number} height already clamped
 */
export function setPlinthSectionHeight(section, height) {
	state.heights[section] = height
	writeSectionHeight(window.localStorage, section, height)
}

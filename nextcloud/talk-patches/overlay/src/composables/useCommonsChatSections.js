/**
 * SPDX-FileCopyrightText: 2026 Commons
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
 * Commons 0079/0080: one shared state for the sidebar chat's sections (see utils/chatSections.js), so the
 * drawer and ChatView (messages and composer) agree.
 */
const state = reactive({
	...CHAT_SECTIONS_DEFAULT,
	heights: readSectionHeights(typeof window !== 'undefined' ? window.localStorage : undefined),
})

/**
 * @return {object} the shared reactive state
 */
export function useCommonsChatSections() {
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
 * collapsed (Commons 0083).
 *
 * @param {string} section people | shared | chat
 */
export function toggleCommonsChatSection(section) {
	applyOpen(toggleChatSection(state, section))
}

/**
 * Opens a section, leaving the others as they are.
 *
 * @param {string} section people | shared | chat
 */
export function openCommonsChatSection(section) {
	if (section === 'people') {
		state.peopleOpen = true
	} else if (section === 'shared') {
		state.sharedOpen = true
	} else {
		state.chatOpen = true
	}
}

export function resetCommonsChatSections() {
	applyOpen(CHAT_SECTIONS_DEFAULT)
}

/**
 * @param {string} section people | shared
 * @param {number} height already clamped
 */
export function setCommonsSectionHeight(section, height) {
	state.heights[section] = height
	writeSectionHeight(window.localStorage, section, height)
}

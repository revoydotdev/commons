/**
 * Commons 0071: the participants drawer inside the Chat tab. Its open/closed state is remembered
 * per browser. Anything other than the stored 'open' is closed, so a broken value never opens it.
 *
 * Pure functions, unit-tested in tests/chat-drawer.test.mjs.
 */

export const CHAT_DRAWER_STORAGE_KEY = 'commons.chatParticipantsDrawer'

/**
 * @param {Storage|null} storage
 * @return {boolean} true only when the stored value is 'open'
 */
export function readChatDrawerOpen(storage) {
	try {
		return storage?.getItem(CHAT_DRAWER_STORAGE_KEY) === 'open'
	} catch {
		return false
	}
}

/**
 * @param {Storage|null} storage
 * @param {boolean} open
 */
export function writeChatDrawerOpen(storage, open) {
	try {
		storage?.setItem(CHAT_DRAWER_STORAGE_KEY, open ? 'open' : 'closed')
	} catch {
		// Storage full or disabled: the drawer still works for this page view.
	}
}

/**
 * Commons 0074: which chat gets the drawer. Exactly one drawer shows where chat is shown:
 * the sidebar chat when the sidebar has one (in a call or a project room), otherwise the main chat.
 * A thread view has no drawer.
 *
 * @param {object} state
 * @param {boolean} state.isSidebar this ChatView is the one in the right sidebar
 * @param {string|null} state.threadId
 * @param {boolean} state.sidebarChatShown the right sidebar has a Chat tab
 * @return {boolean}
 */
export function chatDrawerVisible({ isSidebar, threadId, sidebarChatShown }) {
	if (threadId) {
		return false
	}
	return isSidebar ? sidebarChatShown : !sidebarChatShown
}

export const CHAT_DRAWER_OPEN_EVENT = 'commons-chat-drawer-open'

/** Commons 0078: an open request for the participants section expands it (it is collapsed by default). */
export const CHAT_DRAWER_SECTION_PARTICIPANTS = 'participants'
export const CHAT_DRAWER_SECTION_SEARCH = 'search'

/**
 * Opens the drawer from anywhere (deep links, "Add participants", search shortcut).
 * The mounted drawer listens for the event; the stored state covers one that mounts later.
 * Commons 0078: `section` says what to show: the chat search (default) or the participants list.
 *
 * @param {Storage|null} storage
 * @param {string} [section]
 */
export function requestChatDrawerOpen(storage, section = CHAT_DRAWER_SECTION_SEARCH) {
	writeChatDrawerOpen(storage, true)
	window.dispatchEvent(new CustomEvent(CHAT_DRAWER_OPEN_EVENT, { detail: { section } }))
}

/**
 * Commons 0078: the number in the "Participants (n)" heading: people in the call right now.
 * A participant counts when its inCall flags are set and are not the disconnected value.
 *
 * @param {Array<{inCall?: number}>|null|undefined} participants
 * @param {number} disconnectedFlag PARTICIPANT.CALL_FLAG.DISCONNECTED
 * @return {number}
 */
export function participantsHeadingCount(participants, disconnectedFlag) {
	if (!Array.isArray(participants)) {
		return 0
	}
	return participants.filter((p) => p && p.inCall && p.inCall !== disconnectedFlag).length
}

/** Commons 0078: the Shared items pop-up asks the sidebar to open on its threads list. */
export const COMMONS_SHOW_THREADS_EVENT = 'commons-show-threads'

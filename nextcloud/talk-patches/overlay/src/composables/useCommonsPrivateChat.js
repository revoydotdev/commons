/**
 * Commons 0079: per-room private-message state (who the composer sends to, and the private messages to and
 * from this room's members since the chat opened). Shared by the composer row, the participants list and the
 * chat's author names, which can all pick a recipient.
 */
import { reactive } from 'vue'
import { addPrivateItem, assignPrivateColor, PRIVATE_COLORS } from '../utils/privateChat.js'

const rooms = reactive({})

/**
 * @param {string} token the group room
 * @return {{target: {userId: string, displayName: string}|null, items: Array<object>, since: number, enabled: boolean}}
 */
export function privateChatState(token) {
	if (!rooms[token]) {
		rooms[token] = { target: null, items: [], since: Math.floor(Date.now() / 1000) - 5, enabled: false, colors: {} }
	}
	return rooms[token]
}

/**
 * Chooses who the composer sends to; null sends to everyone.
 *
 * @param {string} token
 * @param {{userId: string, displayName: string}|null} target
 */
export function setPrivateTarget(token, target) {
	const state = privateChatState(token)
	if (target) {
		assignPrivateColor(state.colors, target.userId)
	}
	state.target = target ? { userId: target.userId, displayName: target.displayName || target.userId } : null
}

/**
 * @param {string} token
 * @param {object} item
 */
export function addPrivateChatItem(token, item) {
	const state = privateChatState(token)
	if (item?.userId) {
		assignPrivateColor(state.colors, item.userId)
	}
	state.items = addPrivateItem(state.items, item)
}

/**
 * Whether this room's visible chat offers private messages (set by the composer row while it is mounted).
 *
 * @param {string} token
 * @return {boolean}
 */
export function privateChatEnabled(token) {
	return !!rooms[token]?.enabled
}

/**
 * Commons 0080: the colour of private messages with this person in this room (assigned on first use).
 *
 * @param {string} token the room
 * @param {string} userId the other person
 * @return {string} a CSS colour
 */
export function privateChatColor(token, userId) {
	const index = rooms[token]?.colors?.[userId]
	return PRIVATE_COLORS[index ?? 0]
}

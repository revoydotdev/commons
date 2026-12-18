/**
 * Commons 0079: Zoom-style private messages in a group room's chat, carried by Talk's own one-to-one
 * conversations (Talk has no message that only one person in a group room can see). The composer's "To:"
 * row picks Everyone (the room) or one member; a private message is posted to the 1:1 conversation with that
 * member, and private messages to and from members of this room appear in the room's chat under
 * "Privately to X" / "Privately from X". Members only: guests have no 1:1 conversations.
 *
 * Pure functions, unit-tested in tests/chat-sections-private-chat.test.mjs.
 */

export const ONE_TO_ONE_TYPE = 1
export const GROUP_TYPE = 2
export const PUBLIC_TYPE = 3

/**
 * Who can be messaged privately from this room: signed-in members other than yourself, people in the call
 * first, then by name. Guests, email invitees, groups, federated users and bots cannot.
 *
 * @param {Array<object>|null|undefined} participants the room's participants (store participantsList)
 * @param {string|null} selfUserId
 * @param {number} disconnectedFlag PARTICIPANT.CALL_FLAG.DISCONNECTED
 * @return {Array<{userId: string, displayName: string, inCall: boolean}>}
 */
export function privateRecipients(participants, selfUserId, disconnectedFlag) {
	if (!Array.isArray(participants) || !selfUserId) {
		return []
	}
	const seen = new Set()
	const people = []
	for (const p of participants) {
		if (!p || p.actorType !== 'users' || !p.actorId || p.actorId === selfUserId || seen.has(p.actorId)) {
			continue
		}
		seen.add(p.actorId)
		people.push({
			userId: p.actorId,
			displayName: p.displayName || p.actorId,
			inCall: !!p.inCall && p.inCall !== disconnectedFlag,
		})
	}
	return people.sort((a, b) => (Number(b.inCall) - Number(a.inCall))
		|| a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }))
}

/**
 * The recipients who are in the call right now; the private-message picker offers only these.
 *
 * @param {Array<object>} recipients from privateRecipients
 * @return {Array<object>}
 */
export function inCallRecipients(recipients) {
	return (recipients || []).filter((r) => r.inCall)
}

/**
 * @param {Array<object>} recipients from privateRecipients
 * @param {string} query
 * @return {Array<object>} those whose name or user id contains the query (case-insensitive)
 */
export function filterRecipients(recipients, query) {
	const q = String(query || '').trim().toLocaleLowerCase()
	if (!q) {
		return recipients
	}
	return recipients.filter((r) => r.displayName.toLocaleLowerCase().includes(q) || r.userId.toLocaleLowerCase().includes(q))
}

/**
 * Private messages are offered in signed-in members' group and public rooms only.
 *
 * @param {{type?: number, remoteServer?: string, readOnly?: number}} conversation
 * @param {string|null} selfUserId
 * @return {boolean}
 */
export function privateChatAvailable(conversation, selfUserId) {
	return !!selfUserId
		&& !!conversation
		&& (conversation.type === GROUP_TYPE || conversation.type === PUBLIC_TYPE)
		&& !conversation.remoteServer
		&& !conversation.readOnly
}

/**
 * A chat message's text with its {placeholders} replaced by the parameters' names.
 *
 * @param {string} message
 * @param {Record<string, {name?: string}>|Array|undefined} parameters
 * @return {string}
 */
export function plainMessageText(message, parameters) {
	const params = parameters && !Array.isArray(parameters) ? parameters : {}
	return String(message || '').replace(/\{([a-z0-9_-]+)\}/gi, (whole, key) => {
		const value = params[key]
		if (!value) {
			return whole
		}
		return value.type === 'user' || value.type === 'guest' || value.type === 'call' ? `@${value.name}` : (value.name ?? whole)
	})
}

/**
 * An incoming private message: the last message of a one-to-one conversation with a member of this room,
 * written by that member at or after `since` (when this chat started listening).
 *
 * @param {object} conversation a conversation from the store
 * @param {{selfUserId: string, since: number, roomUserIds: Set<string>}} context
 * @return {object|null} {key, direction: 'from', userId, displayName, text, timestamp, token}
 */
export function incomingPrivateMessage(conversation, { selfUserId, since, roomUserIds }) {
	if (!conversation || conversation.type !== ONE_TO_ONE_TYPE) {
		return null
	}
	const other = conversation.name
	const last = conversation.lastMessage
	if (!other || other === selfUserId || !roomUserIds.has(other) || !last || typeof last !== 'object') {
		return null
	}
	if (last.systemMessage || last.actorType !== 'users' || last.actorId !== other || !(last.timestamp >= since)) {
		return null
	}
	return {
		key: `${conversation.token}:${last.id}`,
		direction: 'from',
		userId: other,
		displayName: conversation.displayName || last.actorDisplayName || other,
		text: plainMessageText(last.message, last.messageParameters),
		timestamp: last.timestamp,
		token: conversation.token,
	}
}

/**
 * Adds an item once (by key) and keeps the list in time order, at most `limit` long.
 *
 * @param {Array<object>} items
 * @param {object} item
 * @param {number} [limit]
 * @return {Array<object>}
 */
export function addPrivateItem(items, item, limit = 200) {
	if (!item || items.some((i) => i.key === item.key)) {
		return items
	}
	return [...items, item].sort((a, b) => a.timestamp - b.timestamp).slice(-limit)
}

/**
 * Commons 0080: each person you exchange private messages with gets their own colour (pill, chip, group edge),
 * picked at random among the colours nobody else in the room has yet. All are dark enough for white text
 * (6:1 or better).
 */
export const PRIVATE_COLORS = Object.freeze(['#b3261e', '#1b6e3a', '#1d4fa8', '#7b2d9b', '#9a4a00', '#0e6b72', '#a01a68', '#5b5b00'])

/**
 * The colour index for a person, assigned once per room: a random free colour, or a random one when all are taken.
 *
 * @param {Record<string, number>} assigned userId -> colour index, updated in place
 * @param {string} userId the other person
 * @param {Function} [random] Math.random, replaceable in tests
 * @return {number} index into PRIVATE_COLORS
 */
export function assignPrivateColor(assigned, userId, random = Math.random) {
	if (Object.hasOwn(assigned, userId)) {
		return assigned[userId]
	}
	const count = PRIVATE_COLORS.length
	const start = Math.min(count - 1, Math.floor(random() * count))
	const used = new Set(Object.values(assigned))
	for (let i = 0; i < count; i++) {
		const index = (start + i) % count
		if (!used.has(index)) {
			assigned[userId] = index
			return index
		}
	}
	assigned[userId] = start
	return start
}

/**
 * Consecutive private messages with the same person form one group (its colour, one heading), so messages to
 * several people never run together.
 *
 * @param {Array<object>} items in time order
 * @return {Array<{key: string, userId: string, displayName: string, items: Array<object>}>}
 */
export function groupPrivateItems(items) {
	const groups = []
	for (const item of items || []) {
		const last = groups[groups.length - 1]
		if (last && last.userId === item.userId) {
			last.items.push(item)
			last.displayName = item.displayName || last.displayName
		} else {
			groups.push({ key: item.key, userId: item.userId, displayName: item.displayName || item.userId, items: [item] })
		}
	}
	return groups
}

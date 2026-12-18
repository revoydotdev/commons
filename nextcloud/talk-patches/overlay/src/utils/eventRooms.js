/**
 * Commons: event rooms (patch 0022). Pure helpers over the `commonsEventRooms` field patch 0021 adds to a
 * participant's conversation payload: [{ token, name, main }] for the main room and its siblings, [] when
 * the room is in no event set. No Nextcloud imports so it runs under node:test without a build; the URL
 * generator is passed in.
 */

/**
 * The rooms to list, main room first, then siblings in the order the server sent them.
 *
 * @param {object|null|undefined} conversation the current conversation (store object)
 * @param {string|undefined} currentToken token of the room the user is in
 * @return {Array<{token: string, name: string, main: boolean, current: boolean}>} [] when absent or empty
 */
export function eventRoomEntries(conversation, currentToken) {
	const raw = conversation?.commonsEventRooms
	if (!Array.isArray(raw)) {
		return []
	}
	const seen = new Set()
	const entries = []
	for (const item of raw) {
		const token = item?.token
		if (typeof token !== 'string' || token === '' || seen.has(token)) {
			continue
		}
		seen.add(token)
		entries.push({
			token,
			name: typeof item.name === 'string' && item.name !== '' ? item.name : token,
			main: item.main === true,
			current: token === currentToken,
		})
	}
	// Array.prototype.sort is stable: main first, everything else keeps the server order.
	return entries.sort((a, b) => Number(b.main) - Number(a.main))
}

/**
 * Relative URL of a room, with generateUrl('/call/{token}') semantics.
 *
 * @param {string} token room token
 * @param {(url: string, params: object) => string} generate e.g. generateUrl from @nextcloud/router
 * @return {string}
 */
export function eventRoomUrl(token, generate) {
	return generate('/call/{token}', { token })
}

/**
 * The rooms a moderator's "call everyone back" message goes to: every sibling (the main room is where
 * people are called to), including the room the moderator is in.
 *
 * @param {ReturnType<typeof eventRoomEntries>} entries result of eventRoomEntries
 * @return {Array<{token: string, name: string}>}
 */
export function callBackTargets(entries) {
	return entries.filter((entry) => !entry.main).map(({ token, name }) => ({ token, name }))
}

/**
 * The main room entry, or undefined when the list has none (the server sends it unless it was deleted).
 *
 * @param {ReturnType<typeof eventRoomEntries>} entries result of eventRoomEntries
 */
export function mainRoomEntry(entries) {
	return entries.find((entry) => entry.main)
}

/**
 * Commons 0088: which name a guest's browser should take after joining a room, so a returning guest is
 * not asked for their name again. The server's saved name for this guest attendee wins (it survives a lost
 * browser storage, and 0085 brings the same attendee back after a lost session); the name the browser
 * remembers is the fallback, and is then sent to the server for an attendee that has none.
 * Pure ESM, no imports.
 *
 * @param {string|null|undefined} serverName commonsGuestDisplayName from the join response
 * @param {string|null|undefined} storedName the browser's remembered guest nickname
 * @return {{ name: string, pushToServer: boolean }}
 */
export function chooseGuestName(serverName, storedName) {
	const fromServer = typeof serverName === 'string' ? serverName.trim() : ''
	if (fromServer) {
		return { name: fromServer, pushToServer: false }
	}
	const fromBrowser = typeof storedName === 'string' ? storedName.trim() : ''
	if (fromBrowser) {
		return { name: fromBrowser, pushToServer: true }
	}
	return { name: '', pushToServer: false }
}

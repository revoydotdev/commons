/**
 * Commons 0069: the viewer's own tile order in a call. Per viewer only: nothing is signalled to anyone.
 *
 * The order is a list of peer ids in the order the viewer put the tiles. Peers that are not in the list
 * (new participants) append in their natural order; peers that left drop out. Stored in localStorage per
 * room token and pruned when a call has not been seen for a week.
 *
 * Pure functions, unit-tested in tests/tile-order.test.mjs.
 */

export const TILE_ORDER_STORAGE_KEY = 'commons.callTileOrder'
export const TILE_ORDER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * @param {string[]} ids peers currently in the call, in their natural order
 * @param {string[]} order the viewer's saved order (may name peers who are gone)
 * @return {string[]} ids in the viewer's order, with new peers appended
 */
export function applyTileOrder(ids, order) {
	const present = new Set(ids)
	const placed = []
	const seen = new Set()
	for (const id of order || []) {
		if (present.has(id) && !seen.has(id)) {
			placed.push(id)
			seen.add(id)
		}
	}
	for (const id of ids) {
		if (!seen.has(id)) {
			placed.push(id)
			seen.add(id)
		}
	}
	return placed
}

/**
 * Swaps two tiles' positions. Returns the new full order, or the unchanged order when either tile is
 * missing or both are the same tile.
 *
 * @param {string[]} ids peers currently in the call
 * @param {string[]} order the viewer's saved order
 * @param {string} a
 * @param {string} b
 * @return {string[]}
 */
export function swapTiles(ids, order, a, b) {
	const current = applyTileOrder(ids, order)
	const i = current.indexOf(a)
	const j = current.indexOf(b)
	if (i === -1 || j === -1 || i === j) {
		return current
	}
	const next = current.slice()
	next[i] = b
	next[j] = a
	return next
}

/**
 * Moves one tile to a new position (keyboard "Move to" uses this).
 *
 * @param {string[]} ids
 * @param {string[]} order
 * @param {string} id
 * @param {number} position zero-based target index; clamped to the list
 * @return {string[]}
 */
export function moveTile(ids, order, id, position) {
	const current = applyTileOrder(ids, order)
	const from = current.indexOf(id)
	if (from === -1) {
		return current
	}
	const next = current.filter((x) => x !== id)
	const to = Math.max(0, Math.min(next.length, Math.trunc(position)))
	next.splice(to, 0, id)
	return next
}

/**
 * Reads the stored orders. Anything malformed is dropped rather than thrown.
 *
 * @param {Storage|null} storage
 * @return {Record<string, {order: string[], updated: number}>}
 */
export function readTileOrders(storage) {
	let raw
	try {
		raw = storage?.getItem(TILE_ORDER_STORAGE_KEY)
	} catch {
		return {}
	}
	if (!raw) {
		return {}
	}
	let parsed
	try {
		parsed = JSON.parse(raw)
	} catch {
		return {}
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return {}
	}
	const out = {}
	for (const [token, entry] of Object.entries(parsed)) {
		if (entry && Array.isArray(entry.order) && entry.order.every((x) => typeof x === 'string') && Number.isFinite(entry.updated)) {
			out[token] = { order: entry.order, updated: entry.updated }
		}
	}
	return out
}

/**
 * Drops calls that have not been updated for `maxAgeMs`.
 *
 * @param {Record<string, {order: string[], updated: number}>} orders
 * @param {number} now epoch ms
 * @param {number} [maxAgeMs]
 * @return {Record<string, {order: string[], updated: number}>}
 */
export function pruneTileOrders(orders, now, maxAgeMs = TILE_ORDER_MAX_AGE_MS) {
	const out = {}
	for (const [token, entry] of Object.entries(orders)) {
		if (now - entry.updated <= maxAgeMs) {
			out[token] = entry
		}
	}
	return out
}

/**
 * @param {Storage|null} storage
 * @param {string} token room token
 * @param {number} now epoch ms
 * @return {string[]} the saved order for this call, or [] (also after pruning stale calls)
 */
export function loadTileOrder(storage, token, now) {
	const orders = pruneTileOrders(readTileOrders(storage), now)
	return orders[token]?.order ?? []
}

/**
 * Saves the order for one call and prunes stale calls in the same write.
 *
 * @param {Storage|null} storage
 * @param {string} token
 * @param {string[]} order
 * @param {number} now
 */
export function saveTileOrder(storage, token, order, now) {
	const orders = pruneTileOrders(readTileOrders(storage), now)
	orders[token] = { order: order.slice(), updated: now }
	try {
		storage?.setItem(TILE_ORDER_STORAGE_KEY, JSON.stringify(orders))
	} catch {
		// Storage full or disabled: the order still works for this page view.
	}
}

/**
 * Commons 0078: the viewer's own tile takes part in the order under this id, so a tile can be swapped with
 * it (in a two-person call it is the only other tile). It is drawn separately from the peers' tiles, so its
 * place comes from the CSS `order` that pageTileCssOrder gives every tile on the page.
 */
export const SELF_TILE_ID = '__self'

/**
 * @param {string[]} displayedIds the peers on the current page, in the order they are drawn
 * @param {string[]} order the viewer's saved order (may include SELF_TILE_ID)
 * @return {Record<string, number>} CSS order per tile id, the viewer's own tile included; without a saved
 *   place the own tile is last, as upstream draws it
 */
export function pageTileCssOrder(displayedIds, order) {
	const combined = applyTileOrder([...displayedIds, SELF_TILE_ID], order)
	const result = {}
	combined.forEach((id, index) => {
		result[id] = index
	})
	return result
}

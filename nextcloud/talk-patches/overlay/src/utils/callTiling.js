/**
 * Commons 0067/0068: layout math for larger calls. Pure functions only, so the decisions (how many
 * tiles fit, grid or large meeting, which tiles are main, which strip tiles are on screen) are unit-tested
 * in plain Node (tests/call-tiling.test.mjs). The Vue components read these; they do not decide anything.
 *
 * Numbers (CSS px):
 *   - A plain grid tile is at least 224 x 126 (16:9), the size at which a name and the bottom bar stay
 *     legible. Divided by the device pixel ratio factor.
 *   - The grid never exceeds 4 columns or 4 rows, so a screen shows at most 16 tiles (self included).
 *   - Tile gap is 8, as upstream (--grid-gap).
 *   - The call chrome (top bar and bottom bar) is about 120 px tall; it is subtracted from the call height.
 *   - A large meeting (more participants than grid cells) shows 4 main tiles in a 2 x 2 (phone widths:
 *     2 main tiles stacked 1 x 2) and the rest in a scrolling strip: the right edge when the call is at least
 *     600 px wide, the bottom edge below that.
 *
 * No imports on purpose.
 */

export const GRID_GAP = 8
export const TILE_MIN_WIDTH = 320
export const TILE_MIN_HEIGHT = 240
export const GRID_MAX_COLUMNS = 4
export const GRID_MAX_ROWS = 4
export const NARROW_CALL_WIDTH = 600
// Recent speakers kept in the recency list; only the first few can ever be promoted.
export const RECENCY_LIMIT = 8

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

/**
 * How many tiles fit a call area of this size. A column or row count n needs
 * n * min + (n - 1) * GRID_GAP pixels.
 *
 * @param {number} width call area width in CSS px
 * @param {number} height call area height in CSS px (already without the call chrome)
 * @param {number} [dpiFactor] upstream's device pixel ratio factor, clamped to 0.5..2 by the caller
 * @return {{columns:number, rows:number, cells:number}}
 */
export function gridDimensions(width, height, dpiFactor = 1) {
	const minWidth = TILE_MIN_WIDTH / dpiFactor
	const minHeight = TILE_MIN_HEIGHT / dpiFactor
	const fit = (size, min, max) => (size <= 0 ? 1 : clamp(Math.floor((size + GRID_GAP) / (min + GRID_GAP)), 1, max))
	const columns = fit(width, minWidth, GRID_MAX_COLUMNS)
	const rows = fit(height, minHeight, GRID_MAX_ROWS)
	return { columns, rows, cells: columns * rows }
}

// Smallest tile a plain grid may show: 16:9 at 224 x 126. Divided by the device pixel ratio factor.
export const TILE_MIN_FLOW_WIDTH = 224
export const TILE_MIN_FLOW_HEIGHT = 126
// Owner's target: up to this many people visible at once, as a plain grid.
export const GRID_MAX_TILES = GRID_MAX_COLUMNS * GRID_MAX_ROWS

/**
 * Plain grid for `count` tiles (self included). Searches every row count, takes the fewest columns that hold
 * the tiles in that many rows, and keeps the shape with the largest tile area that still meets the minimum tile
 * size. Every row is full except the last, which is centred; all tiles share one size, so no cell is empty
 * mid-row and self (last in reading order) is never narrower than the others.
 *
 * @param {number} count tiles to place, self included
 * @param {number} width grid width (CSS px)
 * @param {number} height grid height (CSS px)
 * @param {number} [dpiFactor]
 * @return {{columns:number, rows:number, perRow:number[]}|null} null when no grid of at most 4 x 4 keeps every
 *   tile at the minimum size (large meeting then)
 */
export function flowLayout(count, width, height, dpiFactor = 1) {
	if (count < 1) {
		return { columns: 0, rows: 0, perRow: [] }
	}
	const minWidth = TILE_MIN_FLOW_WIDTH / dpiFactor
	const minHeight = TILE_MIN_FLOW_HEIGHT / dpiFactor
	let best = null
	for (let rows = 1; rows <= Math.min(GRID_MAX_ROWS, count); rows++) {
		const columns = Math.ceil(count / rows)
		if (columns > GRID_MAX_COLUMNS) {
			continue
		}
		const tileWidth = (width - GRID_GAP * (columns - 1)) / columns
		const tileHeight = (height - GRID_GAP * (rows - 1)) / rows
		if (tileWidth < minWidth || tileHeight < minHeight) {
			continue
		}
		const area = tileWidth * tileHeight
		// Strictly larger wins, so on a tie the shape with fewer rows is kept
		if (!best || area > best.area) {
			best = { columns, rows, area }
		}
	}
	if (!best) {
		return null
	}
	const perRow = []
	let left = count
	for (let r = 0; r < best.rows; r++) {
		const k = Math.min(best.columns, left)
		perRow.push(k)
		left -= k
	}
	return { columns: best.columns, rows: best.rows, perRow }
}

/**
 * Chooses the layout for a call. A plain grid when every tile fits the minimum size (up to 16 tiles); otherwise a
 * large meeting.
 *
 * @param {object} args
 * @param {number} args.participants everyone shown, self included
 * @param {number} args.width call area width (CSS px)
 * @param {number} args.height call area height of the area the grid fills (CSS px); CallView measures #videos
 * @param {number} [args.dpiFactor]
 * @return {{mode:'grid'|'large', columns:number, rows:number, cells:number,
 *   main:number, mainColumns:number, mainRows:number, strip:'right'|'bottom'|null, perRow?:number[]}}
 */
export function chooseLayout({ participants, width, height, dpiFactor = 1 }) {
	const flow = flowLayout(participants, width, Math.max(0, height), dpiFactor)
	if (flow) {
		return { mode: 'grid', columns: flow.columns, rows: flow.rows, cells: flow.columns * flow.rows, main: 0, mainColumns: 0, mainRows: 0, strip: null, perRow: flow.perRow }
	}
	const { columns, rows, cells } = gridDimensions(width, Math.max(0, height), dpiFactor)
	if (width < NARROW_CALL_WIDTH) {
		return { mode: 'large', columns, rows, cells, main: 2, mainColumns: 1, mainRows: 2, strip: 'bottom' }
	}
	return { mode: 'large', columns, rows, cells, main: 4, mainColumns: 2, mainRows: 2, strip: 'right' }
}

/**
 * Pushes speakers to the front of the recency list (most recent first), without duplicates.
 *
 * @param {string[]} recency current list
 * @param {string[]} speakingIds peers speaking now, in any order
 * @return {string[]} new list, at most RECENCY_LIMIT long
 */
export function touchRecency(recency, speakingIds) {
	const fresh = speakingIds.filter((id, i) => speakingIds.indexOf(id) === i)
	return [...fresh, ...recency.filter((id) => !fresh.includes(id))].slice(0, RECENCY_LIMIT)
}

/**
 * Picks the peers for the 2 x 2 (or 1 x 2) main area.
 *
 * Membership: tiles the viewer promoted by clicking the strip (pinned) first, then the most recent
 * speakers (LRU, see touchRecency), then the tiles already shown, then everyone else in stable order.
 *
 * Positions: a tile that stays keeps its slot, and a newcomer takes the slot a leaver freed. So a
 * change of speaker swaps one tile in place instead of reshuffling the whole 2 x 2 on every word.
 *
 * @param {object} args
 * @param {string[]} args.ids everyone in the call, in stable order
 * @param {string[]} args.recency recent speakers, most recent first (see touchRecency)
 * @param {string[]} [args.current] the main tiles shown before this call, in slot order
 * @param {string[]} [args.pinned] tiles promoted by the viewer, most recent promotion first
 * @param {number} args.count how many main tiles there are
 * @return {string[]} main peer ids, in slot order (fewer than count when the call is small)
 */
export function pickMainTiles({ ids, recency, current = [], pinned = [], count }) {
	const present = new Set(ids)
	const picked = []
	const add = (id) => {
		if (picked.length < count && present.has(id) && !picked.includes(id)) {
			picked.push(id)
		}
	}
	pinned.forEach(add)
	recency.filter((id) => present.has(id)).forEach(add)
	current.forEach(add)
	ids.forEach(add)

	// Keep each tile that is still picked in its slot; the rest fill the free slots in pick order.
	const slots = Array(count).fill(null)
	const newcomers = []
	for (const id of picked) {
		const slot = current.indexOf(id)
		if (slot >= 0 && slot < count && slots[slot] === null) {
			slots[slot] = id
		} else {
			newcomers.push(id)
		}
	}
	for (const id of newcomers) {
		slots[slots.indexOf(null)] = id
	}
	return slots.filter((id) => id !== null)
}

/**
 * The strip items that are on screen, plus an overscan on each side. Items outside the range get no
 * video at all: their peer is not mounted, so the RemoteVideoBlocker stops the remote camera.
 *
 * @param {object} args
 * @param {number} args.offset scrollTop (or scrollLeft) of the strip
 * @param {number} args.viewport strip height (or width)
 * @param {number} args.itemSize tile height (or width) along the strip
 * @param {number} args.gap gap between tiles
 * @param {number} args.count number of strip items
 * @param {number} [args.overscan]
 * @return {{start:number, end:number}} inclusive indexes; end < start when nothing is visible
 */
export function stripVisibleRange({ offset, viewport, itemSize, gap, count, overscan = 1 }) {
	if (count <= 0 || itemSize <= 0) {
		return { start: 0, end: -1 }
	}
	const step = itemSize + gap
	const start = Math.min(count - 1, Math.max(0, Math.floor(Math.max(0, offset) / step) - overscan))
	const end = Math.min(count - 1, Math.floor((Math.max(0, offset) + Math.max(0, viewport)) / step) + overscan)
	return { start, end }
}

/**
 * Size of one strip tile for a large meeting.
 *
 * @param {number} width call width
 * @param {'right'|'bottom'} strip
 * @return {{width:number, height:number}} 16:9 tiles on the right edge, 16:9 at 160 px wide on the bottom edge
 */
export function stripTileSize(width, strip) {
	if (strip === 'bottom') {
		return { width: 160, height: 90 }
	}
	const stripWidth = clamp(Math.round(width * 0.18), 160, 288)
	return { width: stripWidth, height: Math.round((stripWidth * 9) / 16) }
}

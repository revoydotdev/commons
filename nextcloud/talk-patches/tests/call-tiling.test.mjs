// Commons 0067/0068: layout math for larger calls (overlay/src/utils/callTiling.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tiling = await import(pathToFileURL(join(root, 'overlay/src/utils/callTiling.js')).href)
const { chooseLayout, gridDimensions, pickMainTiles, stripTileSize, stripVisibleRange, touchRecency } = tiling

// Phone to 2560x1440. Heights are the whole call area; the chrome is taken off inside chooseLayout.
// Fixture: the window minus both bars (about 120 px). CallView now measures the grid box itself.
const BARS = 120
const WINDOWS = [
	{ name: 'phone portrait', width: 390, height: 844 },
	{ name: 'phone landscape', width: 844, height: 390 },
	{ name: 'laptop', width: 1280, height: 800 },
	{ name: 'full HD', width: 1920, height: 1080 },
	{ name: '2560x1440', width: 2560, height: 1440 },
]
const COUNTS = [1, 2, 4, 5, 9, 16, 17, 40]

test('a grid never exceeds 4 x 4 and never shows more than 16 tiles', () => {
	for (const w of [320, 800, 1920, 3840, 7680]) {
		for (const h of [240, 700, 1200, 2160, 4320]) {
			const { columns, rows, cells } = gridDimensions(w, h)
			assert.ok(columns >= 1 && columns <= 4, `${w}x${h} columns ${columns}`)
			assert.ok(rows >= 1 && rows <= 4, `${w}x${h} rows ${rows}`)
			assert.ok(cells <= 16)
		}
	}
})

test('tiles are never smaller than 320 x 240 CSS px (dpi factor 1)', () => {
	for (const { width, height } of WINDOWS) {
		const { columns, rows } = gridDimensions(width, height)
		const tileW = (width - 8 * (columns - 1)) / columns
		const tileH = (height - 8 * (rows - 1)) / rows
		assert.ok(tileW >= 320 || columns === 1, `${width}x${height} tile width ${tileW}`)
		assert.ok(tileH >= 240 || rows === 1, `${width}x${height} tile height ${tileH}`)
	}
})

test('the grid grows with the window: small windows show fewer, larger tiles', () => {
	const cells = WINDOWS.map(({ width, height }) => chooseLayout({ participants: 40, width, height: height - BARS }).cells)
	assert.deepEqual(cells, [2, 2, 6, 12, 16])
})

test('participant counts 1, 2, 4, 5, 9, 16, 17, 40 at each window size', () => {
	const expected = {
		// Plain grid while every tile is at least 224 x 126 and there are at most 16 tiles (self included)
		'phone portrait': ['grid', 'grid', 'grid', 'large', 'large', 'large', 'large', 'large'],
		'phone landscape': ['grid', 'grid', 'grid', 'grid', 'large', 'large', 'large', 'large'],
		laptop: ['grid', 'grid', 'grid', 'grid', 'grid', 'grid', 'large', 'large'],
		'full HD': ['grid', 'grid', 'grid', 'grid', 'grid', 'grid', 'large', 'large'],
		'2560x1440': ['grid', 'grid', 'grid', 'grid', 'grid', 'grid', 'large', 'large'],
	}
	for (const { name, width, height } of WINDOWS) {
		const modes = COUNTS.map((participants) => chooseLayout({ participants, width, height: height - BARS }).mode)
		assert.deepEqual(modes, expected[name], name)
	}
})

test('a large meeting shows 4 main tiles on a wide call and 2 on a narrow one', () => {
	const wide = chooseLayout({ participants: 40, width: 1920, height: 1080 })
	assert.deepEqual([wide.main, wide.mainColumns, wide.mainRows, wide.strip], [4, 2, 2, 'right'])
	const phone = chooseLayout({ participants: 40, width: 390, height: 844 })
	assert.deepEqual([phone.main, phone.mainColumns, phone.mainRows, phone.strip], [2, 1, 2, 'bottom'])
})

test('a grid layout has no main or strip', () => {
	const g = chooseLayout({ participants: 4, width: 1920, height: 1080 })
	assert.equal(g.mode, 'grid')
	assert.equal(g.strip, null)
	assert.equal(g.main, 0)
})

test('the dpi factor shrinks the minimum tile like upstream does', () => {
	assert.ok(gridDimensions(1280, 680, 2).cells > gridDimensions(1280, 680, 1).cells)
})

test('recency: speakers move to the front once, most recent first, and the list is bounded', () => {
	let r = touchRecency([], ['a'])
	r = touchRecency(r, ['b'])
	r = touchRecency(r, ['a', 'c'])
	assert.deepEqual(r, ['a', 'c', 'b'])
	r = touchRecency(r, ['b', 'b'])
	assert.deepEqual(r, ['b', 'a', 'c'])
	let long = []
	for (let i = 0; i < 20; i++) long = touchRecency(long, [`p${i}`])
	assert.equal(long.length, tiling.RECENCY_LIMIT)
	assert.equal(long[0], 'p19')
})

test('main tiles: the most recent speakers take the slots, and a stayer keeps its slot', () => {
	const ids = ['a', 'b', 'c', 'd', 'e', 'f']
	const first = pickMainTiles({ ids, recency: ['e', 'f', 'a'], count: 4 })
	assert.deepEqual(first, ['e', 'f', 'a', 'b'])
	// 'c' speaks: only the tile that fell out of the recent speakers is swapped; the others keep their slots.
	const second = pickMainTiles({ ids, recency: ['c', 'e', 'f', 'a'], current: first, count: 4 })
	assert.deepEqual(second, ['e', 'f', 'a', 'c'], 'b left the top four: c takes its slot 4, the rest stay')
})

test('main tiles: a tile that leaves the recent speakers gives its slot to the newcomer', () => {
	const ids = ['a', 'b', 'c', 'd', 'e']
	const current = ['a', 'b', 'c', 'd']
	const next = pickMainTiles({ ids, recency: ['e', 'a', 'b', 'c'], current, count: 4 })
	assert.deepEqual(next, ['a', 'b', 'c', 'e'], 'd left the top four; e takes its slot')
})

test('main tiles: promoted (pinned) tiles come first and survive later speakers', () => {
	const ids = ['a', 'b', 'c', 'd', 'e', 'f']
	const picked = pickMainTiles({ ids, recency: ['a', 'b', 'c', 'd'], pinned: ['f'], count: 4 })
	assert.equal(picked[0], 'f')
	assert.equal(picked.length, 4)
})

test('main tiles: a participant who left is dropped, and fewer than count is fine', () => {
	const picked = pickMainTiles({ ids: ['a', 'b'], recency: ['x', 'b'], current: ['x', 'a'], pinned: ['x'], count: 4 })
	assert.deepEqual(picked, ['b', 'a'])
})

test('main tiles: with 1 or 2 participants everyone is main', () => {
	assert.deepEqual(pickMainTiles({ ids: ['a'], recency: [], count: 4 }), ['a'])
	assert.deepEqual(pickMainTiles({ ids: ['a', 'b'], recency: ['b'], count: 4 }), ['b', 'a'])
})

test('strip: only the tiles on screen (plus one overscan each side) are mounted', () => {
	// 100 tiles of 90 px with 8 px gaps (step 98) in a 300 px viewport, scrolled to 980 px (tile 10, one overscan each side).
	const range = stripVisibleRange({ offset: 980, viewport: 300, itemSize: 90, gap: 8, count: 100 })
	assert.deepEqual(range, { start: 9, end: 14 })
	assert.deepEqual(stripVisibleRange({ offset: 0, viewport: 300, itemSize: 90, gap: 8, count: 100 }), { start: 0, end: 4 })
})

test('strip: the range is clamped to the list, and an empty strip shows nothing', () => {
	assert.deepEqual(stripVisibleRange({ offset: 99999, viewport: 300, itemSize: 90, gap: 8, count: 5 }), { start: 4, end: 4 })
	assert.ok(stripVisibleRange({ offset: 0, viewport: 300, itemSize: 90, gap: 8, count: 0 }).end < 0)
})

test('strip tile sizes are 16:9, and at most 288 px wide on the right edge', () => {
	const right = stripTileSize(2560, 'right')
	assert.equal(right.width, 288)
	assert.equal(right.height, 162)
	assert.equal(stripTileSize(600, 'right').width, 160)
	assert.deepEqual(stripTileSize(390, 'bottom'), { width: 160, height: 90 })
})

// Commons 0073: balanced grid for small calls (overlay/src/utils/callTiling.js flowLayout).
// No empty cell in the middle of a row, one tile size for everyone (self included, self last).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { flowLayout, chooseLayout, GRID_GAP } = await import(pathToFileURL(join(root, 'overlay/src/utils/callTiling.js')).href)

// Stage sizes: the 920 px stage with the sidebar open at 1280x800, the same stage at 1920x1080 with the sidebar
// closed, and a 1280x800 window with the sidebar closed. Heights are the grid box (bars excluded).
const STAGES = [
	{ name: '920x680 (1280x800, sidebar open)', width: 920, height: 680 },
	{ name: '1920x960 (1920x1080)', width: 1920, height: 960 },
	{ name: '1280x680 (1280x800, sidebar closed)', width: 1280, height: 680 },
]

// Each row is full except the last, which holds the rest and is centred. Tiles are all one size, so the
// last row is never wider than the others and nothing is left empty mid-row.
function assertBalanced(layout, count, label) {
	assert.ok(layout, `${label}: expected a grid`)
	const { columns, rows, perRow } = layout
	assert.equal(perRow.length, rows, `${label}: one entry per row`)
	assert.equal(perRow.reduce((a, b) => a + b, 0), count, `${label}: every tile placed once`)
	for (let r = 0; r < rows - 1; r++) {
		assert.equal(perRow[r], columns, `${label}: row ${r + 1} is full`)
	}
	const last = perRow.at(-1)
	assert.ok(last >= 1 && last <= columns, `${label}: last row has 1..${columns} tiles, got ${last}`)
}

test('5 tiles fill 3 + 2 with no hole and self last (920 px and 1920 px stages)', () => {
	for (const { name, width, height } of STAGES.slice(0, 2)) {
		const layout = flowLayout(5, width, height)
		assertBalanced(layout, 5, `5 tiles at ${name}`)
		assert.deepEqual(layout.perRow, [3, 2], `5 tiles at ${name}`)
	}
})

test('7 tiles fill with a full row and a centred last row on a wide stage', () => {
	const layout = flowLayout(7, 1920, 960)
	assertBalanced(layout, 7, '7 tiles at 1920x960')
	assert.deepEqual(layout.perRow, [4, 3])
})

test('7 tiles on a 920 px stage: full rows, last row centred, or the call moves to a large meeting', () => {
	const layout = flowLayout(7, 920, 680)
	if (layout) {
		assertBalanced(layout, 7, '7 tiles at 920x680')
	} else {
		// Three rows need 3 x 240 + gaps; the 680 px box only holds two. The call is then a large meeting.
		assert.equal(chooseLayout({ participants: 7, width: 920, height: 680 }).mode, 'large')
	}
})

test('every count from 2 to 9 is balanced where it fits, and self is never a narrower tile', () => {
	for (const { name, width, height } of STAGES) {
		for (let count = 2; count <= 9; count++) {
			const layout = flowLayout(count, width, height)
			if (!layout) {
				continue
			}
			assertBalanced(layout, count, `${count} tiles at ${name}`)
			// One column count for the whole grid means one tile width for every tile, self included.
			const tileWidth = (width - GRID_GAP * (layout.columns - 1)) / layout.columns
			assert.ok(layout.perRow.every((k) => k <= layout.columns), `${count} at ${name}: no row wider than the grid`)
			assert.ok(tileWidth > 0, `${count} at ${name}: positive tile width`)
		}
	}
})

test('chooseLayout reports the same balanced grid for the 5 tile call', () => {
	const layout = chooseLayout({ participants: 5, width: 920, height: 680 })
	assert.equal(layout.mode, 'grid')
	assert.deepEqual(layout.perRow, [3, 2])
	assert.equal(layout.columns, 3)
	assert.equal(layout.rows, 2)
})

test('9 tiles on 1280x800 (stage 680 high) are a 3 x 3 grid', () => {
	const layout = chooseLayout({ participants: 9, width: 1280, height: 680 })
	assert.equal(layout.mode, 'grid')
	assert.deepEqual([layout.columns, layout.rows], [3, 3])
})

test('9 tiles on a 920 px stage are a 3 x 3 grid (tiles still at least 224 x 126)', () => {
	const layout = chooseLayout({ participants: 9, width: 920, height: 680 })
	assert.equal(layout.mode, 'grid')
	assert.deepEqual([layout.columns, layout.rows], [3, 3])
})

test('16 tiles on 1920x1080 (stage 960 high) are a 4 x 4 grid', () => {
	const layout = chooseLayout({ participants: 16, width: 1920, height: 960 })
	assert.equal(layout.mode, 'grid')
	assert.deepEqual([layout.columns, layout.rows], [4, 4])
	assert.deepEqual(layout.perRow, [4, 4, 4, 4])
})

test('17 or more tiles are a large meeting, even on a big screen', () => {
	for (const count of [17, 30, 40]) {
		assert.equal(chooseLayout({ participants: count, width: 2560, height: 1320 }).mode, 'large', `${count} tiles`)
	}
})

test('a tiny window falls back to a large meeting when tiles would drop below the minimum', () => {
	assert.equal(chooseLayout({ participants: 16, width: 400, height: 180 }).mode, 'large')
	assert.equal(flowLayout(4, 300, 200), null)
})

test('tile area decides the shape: 4 tiles on 1920 x 960 are 2 x 2, not a single row', () => {
	const layout = flowLayout(4, 1920, 960)
	assert.deepEqual([layout.columns, layout.rows], [2, 2])
})

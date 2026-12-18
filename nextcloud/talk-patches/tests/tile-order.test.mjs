// Commons 0069: per-viewer tile order (overlay/src/utils/tileOrder.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = await import(pathToFileURL(join(root, 'overlay/src/utils/tileOrder.js')).href)

// Minimal Storage stand-in.
function memoryStorage(initial = {}) {
	const data = new Map(Object.entries(initial))
	return {
		getItem: (k) => (data.has(k) ? data.get(k) : null),
		setItem: (k, v) => data.set(k, String(v)),
		raw: () => data.get(T.TILE_ORDER_STORAGE_KEY),
	}
}

test('no saved order keeps the natural order', () => {
	assert.deepEqual(T.applyTileOrder(['a', 'b', 'c'], []), ['a', 'b', 'c'])
})

test('a saved order is applied and gone peers drop out', () => {
	assert.deepEqual(T.applyTileOrder(['a', 'b', 'c'], ['c', 'gone', 'a', 'b']), ['c', 'a', 'b'])
})

test('new participants append in their natural order', () => {
	assert.deepEqual(T.applyTileOrder(['a', 'x', 'b', 'y'], ['b', 'a']), ['b', 'a', 'x', 'y'])
})

test('duplicates in a saved order are ignored', () => {
	assert.deepEqual(T.applyTileOrder(['a', 'b'], ['b', 'b', 'a']), ['b', 'a'])
})

test('swapTiles exchanges two positions and leaves the rest alone', () => {
	assert.deepEqual(T.swapTiles(['a', 'b', 'c', 'd'], [], 'a', 'c'), ['c', 'b', 'a', 'd'])
	assert.deepEqual(T.swapTiles(['a', 'b', 'c', 'd'], ['c', 'b', 'a', 'd'], 'c', 'd'), ['d', 'b', 'a', 'c'])
})

test('swapTiles is a no-op for the same tile or a missing one', () => {
	assert.deepEqual(T.swapTiles(['a', 'b'], [], 'a', 'a'), ['a', 'b'])
	assert.deepEqual(T.swapTiles(['a', 'b'], [], 'a', 'zz'), ['a', 'b'])
})

test('moveTile places a tile at a clamped position', () => {
	assert.deepEqual(T.moveTile(['a', 'b', 'c', 'd'], [], 'a', 2), ['b', 'c', 'a', 'd'])
	assert.deepEqual(T.moveTile(['a', 'b', 'c'], [], 'a', 99), ['b', 'c', 'a'])
	assert.deepEqual(T.moveTile(['a', 'b', 'c'], [], 'c', -4), ['c', 'a', 'b'])
})

test('readTileOrders drops malformed storage instead of throwing', () => {
	for (const raw of ['not json', '[]', '"x"', '{"t":{"order":"a","updated":1}}', '{"t":{"order":["a",1],"updated":1}}', '{"t":{"order":["a"]}}']) {
		assert.deepEqual(T.readTileOrders(memoryStorage({ [T.TILE_ORDER_STORAGE_KEY]: raw })), {}, raw)
	}
	assert.deepEqual(T.readTileOrders(null), {})
})

test('saveTileOrder then loadTileOrder round-trips for the same call', () => {
	const s = memoryStorage()
	const now = 1_000_000
	T.saveTileOrder(s, 'room1', ['b', 'a'], now)
	assert.deepEqual(T.loadTileOrder(s, 'room1', now + 5), ['b', 'a'])
	assert.deepEqual(T.loadTileOrder(s, 'room2', now + 5), [])
})

test('calls not seen for a week are pruned on the next write', () => {
	const s = memoryStorage()
	const old = 0
	const now = T.TILE_ORDER_MAX_AGE_MS + 10
	T.saveTileOrder(s, 'stale', ['a'], old)
	T.saveTileOrder(s, 'fresh', ['b'], now)
	const stored = JSON.parse(s.raw())
	assert.deepEqual(Object.keys(stored), ['fresh'])
	assert.deepEqual(T.loadTileOrder(s, 'stale', now), [])
})

test('a broken storage object never throws', () => {
	const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('full') } }
	assert.deepEqual(T.loadTileOrder(broken, 'r', 0), [])
	T.saveTileOrder(broken, 'r', ['a'], 0)
})

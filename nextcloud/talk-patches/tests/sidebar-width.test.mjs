// Commons 0070: resizable sidebar width (overlay/src/utils/sidebarWidth.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const W = await import(pathToFileURL(join(root, 'overlay/src/utils/sidebarWidth.js')).href)

function memoryStorage(raw) {
	const data = new Map(raw === undefined ? [] : [[W.SIDEBAR_WIDTH_STORAGE_KEY, raw]])
	return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), value: () => data.get(W.SIDEBAR_WIDTH_STORAGE_KEY) }
}

test('the clamp keeps the width between 280 and half the viewport', () => {
	assert.equal(W.clampSidebarWidth(100, 1280), 280)
	assert.equal(W.clampSidebarWidth(360, 1280), 360)
	assert.equal(W.clampSidebarWidth(900, 1280), 640)
	assert.equal(W.clampSidebarWidth(900, 1920), 900)
})

test('on a viewport too narrow for the minimum the sidebar stays at the minimum', () => {
	assert.equal(W.sidebarMaxWidth(390), 280)
	assert.equal(W.clampSidebarWidth(500, 390), 280)
})

test('a non-numeric request falls back to the default, not NaN', () => {
	assert.equal(W.clampSidebarWidth(Number.NaN, 1280), W.SIDEBAR_DEFAULT_WIDTH)
	assert.equal(W.clampSidebarWidth(undefined, 1280), W.SIDEBAR_DEFAULT_WIDTH)
})

test('a saved width that is missing, junk, zero or negative is ignored', () => {
	for (const raw of [undefined, null, '', '   ', 'wide', '0', '-40', 'Infinity']) {
		assert.equal(W.readSidebarWidth(memoryStorage(raw)), null, String(raw))
		assert.equal(W.resolveSidebarWidth(memoryStorage(raw), 1280), W.SIDEBAR_DEFAULT_WIDTH, String(raw))
	}
	assert.equal(W.readSidebarWidth(null), null)
})

test('a saved width is restored and clamped to the current viewport', () => {
	assert.equal(W.resolveSidebarWidth(memoryStorage('500'), 1280), 500)
	// Saved on a big screen, reopened on a phone: clamped, the saved value is kept in storage.
	assert.equal(W.resolveSidebarWidth(memoryStorage('700'), 390), 280)
})

test('writing a width stores a whole number', () => {
	const s = memoryStorage()
	W.writeSidebarWidth(s, 412.6)
	assert.equal(s.value(), '413')
	assert.equal(W.readSidebarWidth(s), 413)
})

test('keyboard steps: arrows move by 16 (64 with Shift), Home and End go to the limits', () => {
	assert.equal(W.nextSidebarWidth(360, 'ArrowLeft', false, 1280), 376)
	assert.equal(W.nextSidebarWidth(360, 'ArrowRight', false, 1280), 344)
	assert.equal(W.nextSidebarWidth(360, 'ArrowLeft', true, 1280), 424)
	assert.equal(W.nextSidebarWidth(630, 'ArrowLeft', false, 1280), 640)
	assert.equal(W.nextSidebarWidth(360, 'Home', false, 1280), 280)
	assert.equal(W.nextSidebarWidth(360, 'End', false, 1280), 640)
	assert.equal(W.nextSidebarWidth(360, 'a', false, 1280), null)
})

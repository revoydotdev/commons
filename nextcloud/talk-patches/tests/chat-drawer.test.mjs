// Commons 0071: participants drawer open state (overlay/src/utils/chatDrawer.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const D = await import(pathToFileURL(join(root, 'overlay/src/utils/chatDrawer.js')).href)

function memoryStorage(raw) {
	const data = new Map(raw === undefined ? [] : [[D.CHAT_DRAWER_STORAGE_KEY, raw]])
	return {
		getItem: (k) => (data.has(k) ? data.get(k) : null),
		setItem: (k, v) => data.set(k, String(v)),
		value: () => data.get(D.CHAT_DRAWER_STORAGE_KEY),
	}
}

test('the drawer starts closed when nothing is stored', () => {
	assert.equal(D.readChatDrawerOpen(memoryStorage()), false)
})

test('only the stored value open reopens it; anything else stays closed', () => {
	assert.equal(D.readChatDrawerOpen(memoryStorage('open')), true)
	for (const raw of ['closed', 'OPEN', '1', 'true', '', 'null', '{"open":true}']) {
		assert.equal(D.readChatDrawerOpen(memoryStorage(raw)), false, JSON.stringify(raw))
	}
})

test('writing the state round-trips', () => {
	const s = memoryStorage()
	D.writeChatDrawerOpen(s, true)
	assert.equal(s.value(), 'open')
	assert.equal(D.readChatDrawerOpen(s), true)
	D.writeChatDrawerOpen(s, false)
	assert.equal(s.value(), 'closed')
	assert.equal(D.readChatDrawerOpen(s), false)
})

test('a storage that throws is treated as closed and never throws', () => {
	const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('full') } }
	assert.equal(D.readChatDrawerOpen(broken), false)
	D.writeChatDrawerOpen(broken, true)
	assert.equal(D.readChatDrawerOpen(null), false)
})

// Commons 0074: exactly one drawer where chat is shown, none in a thread.
test('main chat outside a call shows the drawer', () => {
	assert.equal(D.chatDrawerVisible({ isSidebar: false, threadId: null, sidebarChatShown: false }), true)
})

test('sidebar chat in a call or project room shows the drawer', () => {
	assert.equal(D.chatDrawerVisible({ isSidebar: true, threadId: null, sidebarChatShown: true }), true)
})

test('main chat is hidden while the sidebar already has the chat', () => {
	assert.equal(D.chatDrawerVisible({ isSidebar: false, threadId: null, sidebarChatShown: true }), false)
})

test('thread view has no drawer in either place', () => {
	assert.equal(D.chatDrawerVisible({ isSidebar: false, threadId: '42', sidebarChatShown: false }), false)
	assert.equal(D.chatDrawerVisible({ isSidebar: true, threadId: '42', sidebarChatShown: true }), false)
})

test('requestChatDrawerOpen stores open and dispatches the open event', () => {
	const storage = memoryStorage()
	const seen = []
	const listener = () => seen.push(true)
	globalThis.window ??= new EventTarget()
	window.addEventListener(D.CHAT_DRAWER_OPEN_EVENT, listener)
	D.requestChatDrawerOpen(storage)
	window.removeEventListener(D.CHAT_DRAWER_OPEN_EVENT, listener)
	assert.equal(D.readChatDrawerOpen(storage), true)
	assert.equal(seen.length, 1)
})

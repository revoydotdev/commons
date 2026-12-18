// Commons 0078: Shared items as a button beside the mic, collapsible Participants section, "Chat" title,
// no room name over the sidebar chat, and the viewer's own tile in the drag order.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const T = await import(pathToFileURL(join(root, 'overlay/src/utils/tileOrder.js')).href)
const D = await import(pathToFileURL(join(root, 'overlay/src/utils/chatDrawer.js')).href)

const drawer = read('overlay/src/components/ChatParticipantsDrawer.vue')
const patch = read('patches/0078-shared-items-button-collapsible-participants-self-tile-drag.patch')

// --- own tile in the drag order ---------------------------------------------------------------

test('without a saved place the own tile is drawn last', () => {
	assert.deepEqual(T.pageTileCssOrder(['a', 'b'], []), { a: 0, b: 1, [T.SELF_TILE_ID]: 2 })
})

test('two-person call: dropping the peer on the own tile swaps them', () => {
	const ids = ['peer', T.SELF_TILE_ID]
	const order = T.swapTiles(ids, [], 'peer', T.SELF_TILE_ID)
	assert.deepEqual(order, [T.SELF_TILE_ID, 'peer'])
	assert.deepEqual(T.pageTileCssOrder(['peer'], order), { [T.SELF_TILE_ID]: 0, peer: 1 })
	// and back again, dragging the own tile onto the peer
	const back = T.swapTiles(ids, order, T.SELF_TILE_ID, 'peer')
	assert.deepEqual(T.pageTileCssOrder(['peer'], back), { peer: 0, [T.SELF_TILE_ID]: 1 })
})

test('a saved own-tile place does not disturb the peers\' order', () => {
	const order = [T.SELF_TILE_ID, 'b', 'a']
	assert.deepEqual(T.applyTileOrder(['a', 'b', 'c'], order), ['b', 'a', 'c'])
	assert.deepEqual(T.pageTileCssOrder(['b', 'a', 'c'], order), { [T.SELF_TILE_ID]: 0, b: 1, a: 2, c: 3 })
})

test('VideosGrid gives the own tile an id, makes it draggable and orders every tile', () => {
	assert.match(patch, /^\+\t+:data-peer-id="SELF_TILE_ID"$/m)
	assert.match(patch, /^\+\t+draggable="true"$/m)
	assert.match(patch, /^\+\t+:style="commonsTileStyle\(callParticipantModel\.attributes\.peerId\)"$/m)
	assert.match(patch, /^\+\t+const ids = \[\.\.\.this\.commonsOrderedVideosNatural\.map\(\(model\) => model\.attributes\.peerId\), SELF_TILE_ID\]$/m)
	assert.match(patch, /\.video\.commons-self-moved:last-child \{\n\+\tgrid-column-end: auto;/)
})

// --- participants drawer --------------------------------------------------------------------

test('the heading count is people in the call right now', () => {
	const DISCONNECTED = 0
	assert.equal(D.participantsHeadingCount([{ inCall: 7 }, { inCall: 0 }, { inCall: 3 }, {}], DISCONNECTED), 2)
	assert.equal(D.participantsHeadingCount(null, DISCONNECTED), 0)
})

test('an open request carries its section', () => {
	const seen = []
	const listener = (e) => seen.push(e.detail?.section)
	globalThis.window ??= new EventTarget()
	window.addEventListener(D.CHAT_DRAWER_OPEN_EVENT, listener)
	D.requestChatDrawerOpen(null)
	D.requestChatDrawerOpen(null, D.CHAT_DRAWER_SECTION_PARTICIPANTS)
	window.removeEventListener(D.CHAT_DRAWER_OPEN_EVENT, listener)
	assert.deepEqual(seen, ['search', 'participants'])
})

test('participants are a collapsible section, collapsed by default, under a Participants heading', () => {
	// 0079: the open state is shared (useCommonsChatSections), collapsed by default
	assert.match(read('overlay/src/utils/chatSections.js'), /CHAT_SECTIONS_DEFAULT = Object\.freeze\(\{ peopleOpen: false, sharedOpen: false, chatOpen: true \}\)/)
	assert.match(drawer, /:aria-expanded="peopleOpen \? 'true' : 'false'"/)
	assert.match(drawer, /:aria-controls="peopleId"/)
	assert.match(drawer, /v-if="peopleOpen"\n\t+:id="peopleId"/)
	const heading = drawer.indexOf('commons-chat-drawer__heading"')
	const people = drawer.indexOf('<ParticipantsTab')
	assert.ok(heading > 0 && people > heading, 'heading comes before the list and its search')
	assert.match(drawer, /section === CHAT_DRAWER_SECTION_PARTICIPANTS\) \{\n\t+this\.sections\.peopleOpen = true/)
})

test('the Chat title sits between the sections and the chat search, in the sidebar chat', () => {
	const title = drawer.indexOf('<h3 v-if="showChatTitle" class="commons-chat-drawer__chat-title">')
	assert.ok(title > 0)
	const panelEnd = drawer.indexOf('<ParticipantsTab')
	const search = drawer.indexOf('<SearchMessagesTab')
	assert.ok(title > panelEnd && search > title)
	assert.match(drawer, /showChatTitle: \{ from: 'chatView:isSidebar', default: false \}/)
	// 2026-12-09: left-aligned and bold like the other drawer headings (was small and centred)
	assert.match(drawer, /class="commons-chat-drawer__heading commons-chat-drawer__chat-toggle"/)
	assert.doesNotMatch(drawer, /&__chat-title \{[^}]*justify-content: center;/s)
	// 0080: the divide is drawn by CommonsSectionResizer under each section
	assert.match(read('overlay/src/components/CommonsSectionResizer.vue'), /height: 1px;\n\tbackground: var\(--color-border\);/)
})

// --- sidebar and top bar --------------------------------------------------------------------

test('with a Chat tab there is no Shared items tab and no room name over the chat', () => {
	assert.match(patch, /^\+\t+v-if="showSharedItemsTab && !chatTabShown"$/m)
	assert.match(patch, /^\+\t+:hideName="chatTabShown"$/m)
	assert.match(patch, /^\+\t+<div v-if="!hideName" class="content__scroller animated">$/m)
})

test('0081: the Shared items pop-up button is gone; Shared items is the sidebar drawer (0080)', () => {
	const p81 = read('patches/0081-remove-shared-items-button.patch')
	assert.match(p81, /^-\t\t<TopBarSharedItems v-if="!isSidebar && showSharedItems" :token="token" \/>$/m)
	assert.match(p81, /^-\t\t\t<TopBarSharedItems v-if="!isSidebar && !isInCall && sidebarChatShownHere" :token="token" \/>$/m)
	assert.doesNotMatch(p81, /^\+.*TopBarSharedItems/m)
	assert.ok(!existsSync(join(root, 'overlay/src/components/TopBar/TopBarSharedItems.vue')))
	assert.match(drawer, /<SharedItemsTab :active="sharedOpen" @showThreadsTab="showThreads" \/>/)
	assert.match(patch, /window\.addEventListener\(COMMONS_SHOW_THREADS_EVENT, this\.handleShowThreads\)/)
})

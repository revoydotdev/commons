// Commons 0079/0083: collapsible Chat section (all collapsed stays in the sidebar since 0083), "Expand Chat"; Zoom-style private messages
// carried by 1:1 conversations, from the composer's To: row, the participants list and chat author names.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const S = await import(pathToFileURL(join(root, 'overlay/src/utils/chatSections.js')).href)
const P = await import(pathToFileURL(join(root, 'overlay/src/utils/privateChat.js')).href)
const patch = read('patches/0079-chat-section-collapse-private-messages.patch')
const patch83 = read('patches/0083-drawers-stay-in-sidebar-collapse-arrow.patch')
const projecthubBarCss = read('../projecthub/css/bar.css')
const projecthubTalkCss = read('../projecthub/css/talk.css')
const drawer = read('overlay/src/components/ChatParticipantsDrawer.vue')
const privateChat = read('overlay/src/components/CommonsPrivateChat.vue')

// --- sections -------------------------------------------------------------------------------

test('default: participants and shared items collapsed, chat open', () => {
	assert.deepEqual({ ...S.CHAT_SECTIONS_DEFAULT }, { peopleOpen: false, sharedOpen: false, chatOpen: true })
	assert.equal(S.fillSection(S.CHAT_SECTIONS_DEFAULT), 'chat')
	assert.deepEqual(S.sizedSections(S.CHAT_SECTIONS_DEFAULT), [])
})

test('participants open and chat collapsed: participants fill the sidebar', () => {
	const open = S.toggleChatSection(S.CHAT_SECTIONS_DEFAULT, 'people')
	assert.deepEqual(open, { peopleOpen: true, sharedOpen: false, chatOpen: true })
	assert.equal(S.fillSection(open), 'chat')
	assert.deepEqual(S.sizedSections(open), ['people'])
	const fill = S.toggleChatSection(open, 'chat')
	assert.deepEqual(fill, { peopleOpen: true, sharedOpen: false, chatOpen: false })
	assert.equal(S.fillSection(fill), 'people')
	assert.deepEqual(S.sizedSections(fill), [])
})

test('every section above the filling one is sized', () => {
	const all = { peopleOpen: true, sharedOpen: true, chatOpen: true }
	assert.deepEqual(S.sizedSections(all), ['people', 'shared'])
	assert.equal(S.fillSection({ peopleOpen: true, sharedOpen: true, chatOpen: false }), 'shared')
	assert.deepEqual(S.sizedSections({ peopleOpen: true, sharedOpen: true, chatOpen: false }), ['people'])
})

test('0083: all collapsed stays all collapsed (no fold, nothing reopens by itself)', () => {
	const none = S.toggleChatSection(S.CHAT_SECTIONS_DEFAULT, 'chat')
	assert.deepEqual(none, { peopleOpen: false, sharedOpen: false, chatOpen: false })
	assert.equal(S.fillSection(none), null)
	assert.deepEqual(S.sizedSections(none), [])
	assert.deepEqual(S.toggleChatSection({ peopleOpen: false, sharedOpen: true, chatOpen: false }, 'shared'), { peopleOpen: false, sharedOpen: false, chatOpen: false })
	assert.deepEqual(S.toggleChatSection(none, 'shared'), { peopleOpen: false, sharedOpen: true, chatOpen: false })
	assert.equal(S.CHAT_SECTIONS_FOLD_EVENT, undefined)
	assert.equal(S.onlySection, undefined)
	const composable = read('overlay/src/composables/useCommonsChatSections.js')
	assert.doesNotMatch(composable, /dispatchEvent|strip/)
})

test('section heights: clamped, keyboard steps, saved per browser', () => {
	assert.equal(S.clampSectionHeight(10), S.SECTION_HEIGHT_MIN)
	assert.equal(S.clampSectionHeight(5000, 400), 400)
	assert.equal(S.clampSectionHeight(Number.NaN), S.SECTION_HEIGHT_DEFAULT)
	// the filling section and every heading keep their room
	assert.equal(S.sectionMaxHeight(900, 200), 900 - 200 - S.SECTION_FILL_RESERVE - 3 * S.SECTION_HEADING_HEIGHT)
	assert.equal(S.sectionMaxHeight(100), S.SECTION_HEIGHT_MIN)
	assert.equal(S.sectionMaxHeight(0), Number.POSITIVE_INFINITY)
	assert.equal(S.nextSectionHeight(240, 'ArrowDown', false, 1000), 256)
	assert.equal(S.nextSectionHeight(240, 'ArrowUp', true, 1000), 176)
	assert.equal(S.nextSectionHeight(240, 'Home', false, 1000), S.SECTION_HEIGHT_MIN)
	assert.equal(S.nextSectionHeight(240, 'End', false, 500), 500)
	assert.equal(S.nextSectionHeight(240, 'a', false, 500), null)
	const store = new Map()
	const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
	assert.deepEqual(S.readSectionHeights(storage), { people: S.SECTION_HEIGHT_DEFAULT, shared: S.SECTION_HEIGHT_DEFAULT })
	S.writeSectionHeight(storage, 'shared', 333.4)
	assert.deepEqual(S.readSectionHeights(storage), { people: S.SECTION_HEIGHT_DEFAULT, shared: 333 })
	assert.deepEqual(S.readSectionHeights({ getItem: () => { throw new Error('denied') } }), { people: 240, shared: 240 })
})

test('drawer: three sections that slide, sized ones take their dragged height, the lowest open one fills', () => {
	const people = drawer.indexOf('<ParticipantsTab')
	const shared = drawer.indexOf('<SharedItemsTab :active="sharedOpen"')
	const chat = drawer.indexOf('class="commons-chat-drawer__chat-title"')
	assert.ok(people > 0 && shared > people && chat > shared, 'participants, shared items, chat')
	assert.equal((drawer.match(/<Transition name="commons-slide">/g) || []).length, 2)
	assert.equal((drawer.match(/<CommonsSectionResizer\n/g) || []).length, 2)
	assert.match(drawer, /:enabled="isSized\('people'\)"/)
	assert.match(drawer, /:enabled="isSized\('shared'\)"/)
	assert.match(drawer, /return this\.isSized\(section\) \? \{ height: `\$\{this\.heightOf\(section\)\}px` \} : undefined/)
	assert.match(drawer, /:class="\{ 'commons-chat-drawer--fill': drawerFills \}"/)
	assert.match(drawer, /\.commons-slide-enter-from,\n\.commons-slide-leave-to \{\n\theight: 0 !important;/)
	assert.match(drawer, /prefers-reduced-motion: reduce/)
	// Shared items loads its overview each time the section opens
	assert.match(drawer, /this\.sharedItemsStore\.fetchSharedItemsOverview\(this\.token\)/)
	assert.match(drawer, /class="commons-chat-drawer__heading commons-chat-drawer__chat-toggle"\n\t+:aria-expanded="chatOpen \? 'true' : 'false'"\n\t+@click="toggleChat">/)
	assert.match(drawer, /v-show="chatOpen \|\| !showChatTitle"\n\t+class="commons-chat-drawer__search"/)
	// the main chat (outside the sidebar) never folds anything
	assert.match(drawer, /if \(!this\.showChatTitle\) \{\n\t+this\.sections\.peopleOpen = !this\.sections\.peopleOpen/)
})

test('section resizer: drags and arrow keys set the height above it; a plain divide when nothing is sized', () => {
	const resizer = read('overlay/src/components/CommonsSectionResizer.vue')
	assert.match(resizer, /role="separator"\n\t+aria-orientation="horizontal"/)
	assert.match(resizer, /this\.\$emit\('resize', this\.clamp\(this\.startHeight \+ event\.clientY - this\.startY\)\)/)
	assert.match(resizer, /nextSectionHeight\(this\.height, event\.key, event\.shiftKey, this\.max\)/)
	assert.match(resizer, /cursor: row-resize;/)
	assert.match(resizer, /<div v-else class="commons-section-resizer" role="separator" aria-orientation="horizontal" \/>/)
})

test('0083: no top-bar strip; the sidebar keeps its toggle and its collapse arrow shows in project rooms', () => {
	assert.equal(existsSync(join(root, 'overlay/src/components/TopBar/CommonsDrawerStrip.vue')), false)
	assert.match(patch83, /^-\t+<CommonsDrawerStrip v-if="!isSidebar && commonsChatSections\.strip\.shown" :token="token" \/>$/m)
	assert.match(patch83, /^-\t+:noToggle="commonsStripMode"$/m)
	assert.match(patch83, /^-\t+window\.addEventListener\(CHAT_SECTIONS_FOLD_EVENT, this\.handleSectionsFold\)$/m)
	assert.doesNotMatch(patch83, /^\+.*(?:commonsStrip|CommonsDrawerStrip|CHAT_SECTIONS_(?:UN)?FOLD_EVENT)/m)
	// the reopen button is wide enough for its label, and the top bar keeps clear of it
	assert.match(patch83, /^\+\.commons-expand-chat-toggle\.button-vue:not\(#commons-expand-chat-specificity\) \{$/m)
	assert.match(patch83, /^\+\.content:has\(\.app-sidebar__toggle\.commons-expand-chat-toggle\) \{$/m)
	// ProjectHub hides the sidebar title in project rooms but not the 0075 arrow, and reserves no empty header row
	assert.doesNotMatch(projecthubBarCss, /\.app-sidebar__close/)
	assert.match(projecthubBarCss, /\.app-sidebar-header__mainname-container/)
	assert.doesNotMatch(projecthubTalkCss, /app-sidebar-header/)
})

test('0083: the To: row uses the composer columns, so Everyone lines up with the message box', () => {
	assert.match(privateChat, /<div class="commons-private-chat" :class="\{ 'commons-private-chat--sidebar': inSidebar \}">/)
	assert.match(privateChat, /inSidebar: \{ from: 'chatView:isSidebar', default: false \}/)
	assert.match(privateChat, /column-gap: var\(--default-grid-baseline\);/)
	assert.match(privateChat, /max-width: \$messages-input-max-width;\n\t\tmargin-inline: auto;/)
	assert.match(privateChat, /&--sidebar &__to \{\n\t\tmargin-inline-start: calc\(-1 \* var\(--default-grid-baseline\)\);/)
	assert.match(privateChat, /&__to-label \{\n\t\tflex: 0 0 var\(--default-clickable-area\);/)
})

test('ChatView hides messages and composer while the sidebar chat is collapsed', () => {
	assert.match(patch, /^\+\t+v-show="commonsChatOpen"\n \t+v-model:isChatScrolledToBottom/m)
	assert.match(patch, /^\+\t+v-show="commonsChatOpen && !commonsPrivateTarget"$/m)
	assert.match(patch, /return !this\.isSidebar \|\| !this\.showChatDrawer \|\| this\.commonsChatSections\.chatOpen/)
})

test('RightSidebar folds on request, in project rooms too, and its reopen button says Expand Chat', () => {
	assert.match(patch, /return this\.isSidebarAvailable && \(this\.show \|\| \(this\.chatInSidebar && !this\.commonsFolded\)\)/)
	assert.match(patch, /<span class="commons-expand-chat__label">\{\{ t\('spreed', 'Expand Chat'\) \}\}<\/span>\n\+\t+<IconArrowCollapseLeft :size="20" \/>/)
	assert.match(patch, /'aria-label': t\('spreed', 'Expand Chat'\)/)
})

// --- private messages -----------------------------------------------------------------------

const people = [
	{ actorType: 'users', actorId: 'me', displayName: 'Me', inCall: 7 },
	{ actorType: 'users', actorId: 'zoe', displayName: 'Zoe', inCall: 0 },
	{ actorType: 'users', actorId: 'amy', displayName: 'Amy', inCall: 0 },
	{ actorType: 'users', actorId: 'bob', displayName: 'Bob', inCall: 3 },
	{ actorType: 'guests', actorId: 'g1', displayName: 'Guest', inCall: 3 },
	{ actorType: 'emails', actorId: 'e1', displayName: 'Mail', inCall: 0 },
	{ actorType: 'groups', actorId: 'proj-x', displayName: 'Group' },
]

test('recipients: members other than yourself, people in the call first, then by name', () => {
	assert.deepEqual(P.privateRecipients(people, 'me', 0).map((r) => r.userId), ['bob', 'amy', 'zoe'])
	assert.deepEqual(P.privateRecipients(people, null, 0), [])
	assert.deepEqual(P.filterRecipients(P.privateRecipients(people, 'me', 0), 'zo').map((r) => r.userId), ['zoe'])
})

test('available in members\' group and public rooms only', () => {
	assert.equal(P.privateChatAvailable({ type: 2 }, 'me'), true)
	assert.equal(P.privateChatAvailable({ type: 3 }, 'me'), true)
	assert.equal(P.privateChatAvailable({ type: 1 }, 'me'), false)
	assert.equal(P.privateChatAvailable({ type: 2 }, null), false, 'guests')
	assert.equal(P.privateChatAvailable({ type: 2, remoteServer: 'x' }, 'me'), false)
	assert.equal(P.privateChatAvailable({ type: 2, readOnly: 1 }, 'me'), false)
})

test('incoming: the last message of a 1:1 with a room member, written by them since the chat opened', () => {
	const roomUserIds = new Set(['bob'])
	const conv = (over) => ({ type: 1, token: 't1', name: 'bob', displayName: 'Bob', lastMessage: { id: 9, actorType: 'users', actorId: 'bob', message: 'hi {mention-user1}', messageParameters: { 'mention-user1': { type: 'user', name: 'Me' } }, timestamp: 200, systemMessage: '' }, ...over })
	const ctx = { selfUserId: 'me', since: 100, roomUserIds }
	assert.deepEqual(P.incomingPrivateMessage(conv({}), ctx), { key: 't1:9', direction: 'from', userId: 'bob', displayName: 'Bob', text: 'hi @Me', timestamp: 200, token: 't1' })
	assert.equal(P.incomingPrivateMessage(conv({ name: 'carl' }), ctx), null, 'not in this room')
	assert.equal(P.incomingPrivateMessage(conv({ type: 2 }), ctx), null, 'not a 1:1')
	assert.equal(P.incomingPrivateMessage(conv({ lastMessage: { id: 9, actorType: 'users', actorId: 'me', timestamp: 200, systemMessage: '' } }), ctx), null, 'my own')
	assert.equal(P.incomingPrivateMessage(conv({ lastMessage: { id: 9, actorType: 'users', actorId: 'bob', timestamp: 50, systemMessage: '' } }), ctx), null, 'before the chat opened')
	assert.equal(P.incomingPrivateMessage(conv({ lastMessage: { id: 9, actorType: 'users', actorId: 'bob', timestamp: 200, systemMessage: 'call_started' } }), ctx), null, 'system message')
})

test('private items are added once and kept in time order', () => {
	let items = []
	items = P.addPrivateItem(items, { key: 'b', timestamp: 2 })
	items = P.addPrivateItem(items, { key: 'a', timestamp: 1 })
	items = P.addPrivateItem(items, { key: 'b', timestamp: 2 })
	assert.deepEqual(items.map((i) => i.key), ['a', 'b'])
})

test('composer row: Everyone pressed by default, un-pressing opens the picker; sending goes to the 1:1', () => {
	assert.match(privateChat, /:pressed="!state\.target"\n\t+@update:pressed="onEveryonePressed">/)
	assert.match(privateChat, /if \(pressed\) \{\n\t+setPrivateTarget\(this\.token, null\)\n\t+this\.closePicker\(\)\n\t+\} else \{\n\t+this\.togglePicker\(\)/)
	assert.match(privateChat, /await this\.\$store\.dispatch\('createOneToOneConversation', target\.userId\)/)
	assert.match(privateChat, /await postNewMessage\(\{ token: conversation\.token, message \}\)/)
	assert.match(privateChat, /subscribe\('notifications:notification:received', this\.onNotification\)/)
	assert.match(patch, /<CommonsPrivateChat v-if="commonsPrivateChat" v-show="commonsChatOpen" :token="token" \/>/)
})

test('participants list, author names and Reply privately pick the private recipient', () => {
	assert.match(patch, /\{\{ t\('spreed', 'Message privately'\) \}\}/)
	assert.match(patch, /return this\.canBeModerated \|\| this\.canSendCallNotification \|\| this\.commonsCanMessagePrivately/)
	assert.match(patch, /@click="commonsOnRowClick">/)
	assert.match(patch, /class="messages__author-button"/)
	assert.match(patch, /if \(privateChatEnabled\(this\.message\.token\)\) \{\n\+\t+setPrivateTarget\(this\.message\.token/)
})

test('the picker offers only the people in the call right now', () => {
	assert.deepEqual(P.inCallRecipients(P.privateRecipients(people, 'me', 0)).map((r) => r.userId), ['bob'])
	assert.deepEqual(P.inCallRecipients(undefined), [])
	assert.match(privateChat, /callRecipients\(\) \{\n\t+return inCallRecipients\(this\.recipients\)/)
	assert.match(privateChat, /return filterRecipients\(this\.callRecipients, this\.query\)/)
	assert.match(privateChat, /t\('spreed', 'No one else is in the call'\)/)
	// incoming private messages are still recognised from any member of the room
	assert.match(privateChat, /roomUserIds\(\) \{\n\t+return new Set\(this\.recipients\.map/)
})

test('the recipient picker is a pop-up over the sidebar, anchored top-right of the To: row, not a dialog', () => {
	assert.doesNotMatch(privateChat, /NcDialog/)
	assert.match(privateChat, /class="commons-private-chat__picker"\n\t+role="dialog"/)
	assert.match(privateChat, /&__picker \{\n\t\tposition: absolute;\n\t\tbottom: calc\(100% \+ 4px\);\n\t\tinset-inline-end: 0;/)
	assert.match(privateChat, /width: min\(100%, 340px\);/)
	assert.match(privateChat, /&__to \{\n\t\tposition: relative;/)
	assert.match(privateChat, /@keydown\.esc\.stop\.prevent="closePicker"/)
	assert.match(privateChat, /document\.addEventListener\('pointerdown', this\.onPointerDown, true\)/)
	assert.match(privateChat, /document\.removeEventListener\('pointerdown', this\.onPointerDown, true\)/)
})

test('private messages: a random colour per person, distinct while colours last', () => {
	const assigned = {}
	const seq = [0.0, 0.0, 0.99]
	const rnd = () => seq.shift() ?? 0
	assert.equal(P.assignPrivateColor(assigned, 'amy', rnd), 0)
	assert.equal(P.assignPrivateColor(assigned, 'bob', rnd), 1, 'the random pick is taken, so the next free one')
	assert.equal(P.assignPrivateColor(assigned, 'cat', rnd), P.PRIVATE_COLORS.length - 1)
	assert.equal(P.assignPrivateColor(assigned, 'amy', () => 0.5), 0, 'stable once assigned')
	const many = {}
	for (let i = 0; i < P.PRIVATE_COLORS.length; i++) {
		P.assignPrivateColor(many, 'u' + i, Math.random)
	}
	assert.equal(new Set(Object.values(many)).size, P.PRIVATE_COLORS.length)
	assert.ok(P.assignPrivateColor(many, 'extra', () => 0.3) < P.PRIVATE_COLORS.length)
})

test('private messages: grouped by person in order, each group in its colour', () => {
	const items = [
		{ key: 'a', userId: 'amy', displayName: 'Amy', direction: 'to', timestamp: 1 },
		{ key: 'b', userId: 'amy', displayName: 'Amy', direction: 'from', timestamp: 2 },
		{ key: 'c', userId: 'bob', displayName: 'Bob', direction: 'to', timestamp: 3 },
		{ key: 'd', userId: 'amy', displayName: 'Amy', direction: 'from', timestamp: 4 },
	]
	assert.deepEqual(P.groupPrivateItems(items).map((g) => [g.userId, g.items.map((i) => i.key)]), [['amy', ['a', 'b']], ['bob', ['c']], ['amy', ['d']]])
	assert.deepEqual(P.groupPrivateItems(undefined), [])
	assert.match(privateChat, /v-for="group in groups"/)
	assert.match(privateChat, /:style="\{ '--commons-pm-color': colorOf\(group\.userId\) \}"/)
	assert.match(privateChat, /:style="\{ '--commons-pm-color': colorOf\(state\.target\.userId\) \}"/)
	assert.match(privateChat, /border-inline-start: 4px solid var\(--commons-pm-color\);/)
	const composable = read('overlay/src/composables/useCommonsPrivateChat.js')
	assert.match(composable, /assignPrivateColor\(state\.colors, target\.userId\)/)
	assert.match(composable, /assignPrivateColor\(state\.colors, item\.userId\)/)
})

test('0082: alone in a call, the empty space says "Please wait for others to join"; guests get no invite prompt', () => {
	const p82 = read('patches/0082-empty-call-wait-message.patch')
	assert.match(p82, /^\+\t+return t\('spreed', 'Please wait for others to join'\)$/m)
	assert.match(p82, /^\+\t+return this\.conversation\?\.participantType === PARTICIPANT\.TYPE\.GUEST$/m)
	assert.match(p82, /^\+\t+if \(this\.isPasswordRequestConversation \|\| this\.isFileConversation \|\| this\.commonsIsGuest\) \{$/m)
	assert.match(p82, /^\+.*&& !this\.commonsIsGuest$/m)
})

test('drawer headings: Chat matches Participants and Shared Items, and Items is capitalised', () => {
	assert.match(drawer, /<span class="commons-chat-drawer__heading-text">\{\{ t\('spreed', 'Shared Items'\) \}\}<\/span>/)
	assert.match(drawer, /<span class="commons-chat-drawer__heading-text">\{\{ t\('spreed', 'Chat'\) \}\}<\/span>/)
	assert.doesNotMatch(drawer, /'Shared items'/)
})

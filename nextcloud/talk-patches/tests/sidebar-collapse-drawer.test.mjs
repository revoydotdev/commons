// Commons 0075: collapse arrow, centred sidebar title, participants drawer without its toggle (static checks).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

const sidebar = read('overlay/src/components/RightSidebar/CommonsAppSidebar.js')
const drawer = read('overlay/src/components/ChatParticipantsDrawer.vue')
const patch = read('patches/0075-sidebar-collapse-arrow-centred-title-drawer-search.patch')

test('CommonsAppSidebar extends NcAppSidebar and keeps its scoped styles', () => {
	assert.match(sidebar, /import NcAppSidebar from '@nextcloud\/vue\/components\/NcAppSidebar'/)
	assert.match(sidebar, /extends: NcAppSidebar,/)
	assert.match(sidebar, /__scopeId: NcAppSidebar\.__scopeId,/)
})

test('the close button icon is a right-facing collapse arrow with a matching label', () => {
	assert.match(sidebar, /import IconArrowCollapseRight from 'vue-material-design-icons\/ArrowCollapseRight\.vue'/)
	assert.match(sidebar, /IconClose: IconArrowCollapseRight,/)
	assert.match(sidebar, /closeTranslated: t\('spreed', 'Collapse sidebar'\)/)
})

test('RightSidebar renders CommonsAppSidebar instead of NcAppSidebar', () => {
	assert.match(patch, /^\+\t<CommonsAppSidebar$/m)
	assert.match(patch, /^\+\t<\/CommonsAppSidebar>$/m)
	assert.match(patch, /^\+import CommonsAppSidebar from '\.\/CommonsAppSidebar\.js'$/m)
	assert.match(patch, /^-import NcAppSidebar from '@nextcloud\/vue\/components\/NcAppSidebar'$/m)
})

test('the sidebar room name is centred', () => {
	assert.match(patch, /content__name--centered/)
	assert.match(patch, /^\+\t+text-align: center;$/m)
})

test('the drawer has no toggle or attendee count and is always shown', () => {
	assert.doesNotMatch(drawer, /commons-chat-drawer__toggle/)
	// 0078: a count is back on the Participants heading, but only of people in the call right now
	assert.match(drawer, /participantsHeadingCount\(this\.\$store\.getters\.participantsList\(this\.token\), PARTICIPANT\.CALL_FLAG\.DISCONNECTED\)/)
	assert.doesNotMatch(drawer, /v-show="isOpen"/)
	assert.doesNotMatch(drawer, /readChatDrawerOpen/)
})

test('the drawer orders participants, divide, then search', () => {
	const people = drawer.indexOf('<ParticipantsTab')
	const search = drawer.indexOf('<SearchMessagesTab')
	assert.ok(people > 0 && search > people, 'participants come before search')
	// 0078: doubled from 3px; 0080: drawn by CommonsSectionResizer, which follows the participants section
	assert.match(read('overlay/src/components/CommonsSectionResizer.vue'), /height: 1px;\n\tbackground: var\(--color-border\);/)
	assert.ok(drawer.indexOf('<CommonsSectionResizer') > people && drawer.indexOf('<CommonsSectionResizer') < search)
})

test('an open request focuses the chat search', () => {
	assert.match(drawer, /window\.addEventListener\(CHAT_DRAWER_OPEN_EVENT, this\.handleOpenRequest\)/)
	assert.match(drawer, /:isActive="searchActive"/)
	assert.match(drawer, /this\.searchActive = true/)
})

// 0022-event-rooms-panel.patch: pure helper tests plus static assertions on the patch (no browser, no
// Nextcloud: nothing here proves the control works in a real call).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { callBackTargets, eventRoomEntries, eventRoomUrl, mainRoomEntry } from '../overlay/src/utils/eventRooms.js'

const patch = fs.readFileSync(new URL('../patches/0022-event-rooms-panel.patch', import.meta.url), 'utf8')
const series = fs.readFileSync(new URL('../patches/series', import.meta.url), 'utf8')

const rooms = [
	{ token: 'kukhd5h7', name: 'Main room', main: true },
	{ token: 'd6zwjtd2', name: 'Room 2', main: false },
	{ token: 't4e8h7he', name: 'Room 3', main: false },
]

test('entries: main first then siblings in server order, current marked', () => {
	const e = eventRoomEntries({ commonsEventRooms: rooms }, 'd6zwjtd2')
	assert.deepEqual(e.map((x) => x.token), ['kukhd5h7', 'd6zwjtd2', 't4e8h7he'])
	assert.deepEqual(e.map((x) => x.current), [false, true, false])
	assert.deepEqual(e.map((x) => x.main), [true, false, false])
})

test('entries: a main that arrives late is moved to the front, siblings keep their order', () => {
	const shuffled = [rooms[1], rooms[2], rooms[0]]
	assert.deepEqual(eventRoomEntries({ commonsEventRooms: shuffled }, 'kukhd5h7').map((x) => x.token),
		['kukhd5h7', 'd6zwjtd2', 't4e8h7he'])
})

test('entries: [] when the field is absent, empty or malformed', () => {
	for (const c of [undefined, null, {}, { commonsEventRooms: [] }, { commonsEventRooms: null }, { commonsEventRooms: 'x' }, { commonsEventRooms: {} }]) {
		assert.deepEqual(eventRoomEntries(c, 'kukhd5h7'), [])
	}
})

test('entries: bad items are skipped, duplicates dropped, missing name falls back to the token', () => {
	const e = eventRoomEntries({ commonsEventRooms: [null, 5, { name: 'x' }, { token: '' }, { token: 'aaaa1111', main: true }, { token: 'aaaa1111', name: 'dup' }] }, 'zzzz')
	assert.deepEqual(e, [{ token: 'aaaa1111', name: 'aaaa1111', main: true, current: false }])
})

test('entries: no current marker when the current token is not in the list', () => {
	assert.ok(eventRoomEntries({ commonsEventRooms: rooms }, 'other000').every((x) => !x.current))
})

test('eventRoomUrl uses the injected generator with /call/{token}', () => {
	const calls = []
	const url = eventRoomUrl('kukhd5h7', (u, p) => { calls.push([u, p]); return u.replace('{token}', p.token) })
	assert.equal(url, '/call/kukhd5h7')
	assert.deepEqual(calls, [['/call/{token}', { token: 'kukhd5h7' }]])
})

test('callBackTargets: every sibling, never the main room', () => {
	const e = eventRoomEntries({ commonsEventRooms: rooms }, 't4e8h7he')
	assert.deepEqual(callBackTargets(e), [{ token: 'd6zwjtd2', name: 'Room 2' }, { token: 't4e8h7he', name: 'Room 3' }])
	assert.equal(mainRoomEntry(e).token, 'kukhd5h7')
	assert.equal(mainRoomEntry([]), undefined)
	assert.deepEqual(callBackTargets([]), [])
})

// ---- static assertions on the patch
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n')
const section = (file) => {
	const start = patch.indexOf(`diff --git a/${file} `)
	assert.ok(start >= 0, `patch touches ${file}`)
	const next = patch.indexOf('\ndiff --git ', start + 1)
	return patch.slice(start, next < 0 ? undefined : next)
}
const menu = section('src/components/TopBar/EventRoomsMenu.vue')
const menuAdded = menu.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n')

test('the patch is listed after 0021 and touches no PHP', () => {
	assert.match(series, /^0021-event-rooms-server\.patch\n0022-event-rooms-panel\.patch$/m)
	assert.doesNotMatch(patch, /^diff --git a\/lib\//m)
})

test('the control is mounted once in TopBar and not gated on a user id or in-call state', () => {
	assert.equal((added.match(/<EventRoomsMenu\b/g) ?? []).length, 1)
	assert.match(added, /<EventRoomsMenu :token="token" :isInCall="isInCall" \/>/)
	assert.doesNotMatch(menuAdded, /getUserId|actorStore|userId|isLoggedIn|currentUser/)
	assert.doesNotMatch(added, /<EventRoomsMenu[^>]*v-if="[^"]*(getUserId|isInCall|isModeratorOrUser)/)
	// shown whenever the conversation lists event rooms
	assert.match(menuAdded, /v-if="entries\.length"/)
})

test('no display:none or hidden-by-style tricks', () => {
	assert.doesNotMatch(menuAdded, /display:\s*none|v-show|visibility:\s*hidden|\.hidden\b/)
})

test('navigation is a full page load and goes through the shared URL helper', () => {
	assert.match(menuAdded, /window\.location\.assign\(/)
	assert.doesNotMatch(menuAdded, /router\.push|\$router|history\.pushState/)
	assert.match(menuAdded, /eventRoomUrl\(/)
	assert.match(menuAdded, /generateUrl/)
})

test('the current room is marked and disabled; the in-call confirm is shown only in a call', () => {
	assert.match(menuAdded, /:disabled="entry\.current"/)
	assert.match(menuAdded, /props\.isInCall/)
	assert.match(menuAdded, /t\('spreed', 'You will leave this call'\)/)
})

test('the call-back action is gated on owner/moderator and confirmed', () => {
	assert.match(menuAdded, /PARTICIPANT\.TYPE\.OWNER/)
	assert.match(menuAdded, /PARTICIPANT\.TYPE\.MODERATOR/)
	assert.match(menuAdded, /v-if="canCallBack"/)
	assert.match(menuAdded, /const canCallBack = computed\(\(\) => isModerator\.value/)
	assert.match(menuAdded, /t\('spreed', 'Call everyone back to the main room'\)/)
	// goes through the existing chat message service, no new endpoint
	assert.match(menuAdded, /postNewMessage/)
	assert.match(menuAdded, /from '\.\.\/\.\.\/services\/messagesService\.ts'/)
	assert.doesNotMatch(menuAdded, /axios\.(post|put|delete)/)
	// a failure toasts the room by name and the loop continues
	assert.match(menuAdded, /catch \(error\) \{[\s\S]*?showError\(t\('spreed', 'Could not call everyone back in \{room\}'/)
	assert.doesNotMatch(menuAdded, /catch \(error\) \{[\s\S]{0,200}?\b(return|break|throw)\b/)
	// confirmation precedes the send
	assert.match(menuAdded, /pending\.value = \{ kind: 'callback'/)
})

test('user-visible strings are translated', () => {
	for (const text of ['Rooms', 'Main room', 'Call everyone back to the main room', 'You will leave this call', 'Cancel']) {
		assert.ok(menuAdded.includes(`t('spreed', '${text}'`), text)
	}
	// no bare text between tags outside t()/mustache
	const template = menuAdded.slice(menuAdded.indexOf('<template>\n'))
	const bare = template.split('\n').filter((l) => /^\s*[A-Za-z][^<>{}=:]*$/.test(l) && !/^\s*(class|:|@|v-)/.test(l))
	assert.deepEqual(bare, [])
})

test('keyboard reachable: standard components, no click-only divs', () => {
	assert.match(menuAdded, /NcActions/)
	assert.match(menuAdded, /NcActionButton/)
	assert.doesNotMatch(menuAdded, /<(div|span|a)\b[^>]*@click/)
})

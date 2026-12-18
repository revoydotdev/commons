// 0087-raise-hand-queue.patch: Zoom-style raised-hand queue (overlay/src/utils/handQueue.js,
// overlay/src/components/CommonsHandQueue.vue) and the moderator "lower hand" control message.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildHandQueue, isModeratorType, COMMONS_LOWER_HAND_ACTION, minutesWaiting, shouldObeyLowerHand } from '../overlay/src/utils/handQueue.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const alice = { attendeeId: 1, actorType: 'users', actorId: 'alice', displayName: 'Alice', sessionIds: ['sa'], participantType: 3 }
const bob = { attendeeId: 2, actorType: 'guests', actorId: 'g1', displayName: 'Bob', sessionIds: ['sb1', 'sb2'], participantType: 4 }
const mod = { attendeeId: 3, actorType: 'users', actorId: 'mod', displayName: 'Mod', sessionIds: ['sm'], participantType: 2 }

test('queue is first raised, first in line, numbered from 1', () => {
	const q = buildHandQueue({ sb1: { state: true, timestamp: 2000 }, sa: { state: true, timestamp: 1000 } }, [alice, bob, mod], 'sm')
	assert.deepEqual(q.map((e) => [e.position, e.displayName]), [[1, 'Alice'], [2, 'Bob']])
})

test('lowered hands are not queued', () => {
	assert.deepEqual(buildHandQueue({ sa: { state: false, timestamp: 1 } }, [alice], null), [])
	assert.deepEqual(buildHandQueue(undefined, [alice], null), [])
})

test('a participant in the call from two sessions is one entry at their earliest time', () => {
	const q = buildHandQueue({ sb1: { state: true, timestamp: 3000 }, sb2: { state: true, timestamp: 500 }, sa: { state: true, timestamp: 1000 } }, [alice, bob], 'sb2')
	assert.equal(q.length, 2)
	assert.deepEqual(q[0].sessionIds.sort(), ['sb1', 'sb2'])
	assert.equal(q[0].displayName, 'Bob')
	assert.equal(q[0].isSelf, true)
})

test('a session not yet in the participants list is still queued, without a name, and ties sort by name', () => {
	const q = buildHandQueue({ sx: { state: true, timestamp: 5 }, sa: { state: true, timestamp: 5 } }, [alice], null)
	assert.deepEqual(q.map((e) => e.displayName), ['', 'Alice'])
	assert.equal(q[0].key, 'ssx')
})

test('a hand without a timestamp goes to the end', () => {
	const q = buildHandQueue({ sa: { state: true }, sb1: { state: true, timestamp: 9 } }, [alice, bob], null)
	assert.deepEqual(q.map((e) => e.displayName), ['Bob', 'Alice'])
	assert.equal(minutesWaiting(q[1].timestamp, 10 ** 13), 0)
})

test('minutes waiting floors and never goes negative', () => {
	assert.equal(minutesWaiting(0, 59999), 0)
	assert.equal(minutesWaiting(0, 125000), 2)
	assert.equal(minutesWaiting(10000, 0), 0)
})

test('moderator types are owner, moderator and guest moderator', () => {
	assert.deepEqual([1, 2, 3, 4, 5, 6].map(isModeratorType), [true, true, false, false, false, true])
})

test('a lower-hand request is obeyed only from a moderator, only when our hand is up, for all or our session', () => {
	const all = { action: COMMONS_LOWER_HAND_ACTION }
	const mine = { action: COMMONS_LOWER_HAND_ACTION, sessionIds: ['sa'] }
	const theirs = { action: COMMONS_LOWER_HAND_ACTION, sessionIds: ['sb1'] }
	assert.equal(shouldObeyLowerHand({ payload: all, sender: mod, selfSessionId: 'sa', handRaised: true }), true)
	assert.equal(shouldObeyLowerHand({ payload: mine, sender: mod, selfSessionId: 'sa', handRaised: true }), true)
	assert.equal(shouldObeyLowerHand({ payload: theirs, sender: mod, selfSessionId: 'sa', handRaised: true }), false)
	assert.equal(shouldObeyLowerHand({ payload: all, sender: bob, selfSessionId: 'sa', handRaised: true }), false)
	assert.equal(shouldObeyLowerHand({ payload: all, sender: undefined, selfSessionId: 'sa', handRaised: true }), false)
	assert.equal(shouldObeyLowerHand({ payload: all, sender: mod, selfSessionId: 'sa', handRaised: false }), false)
	assert.equal(shouldObeyLowerHand({ payload: { action: 'forceMute' }, sender: mod, selfSessionId: 'sa', handRaised: true }), false)
	assert.equal(shouldObeyLowerHand({ payload: mine, sender: mod, selfSessionId: null, handRaised: true }), false)
})

const patch = read('patches/0087-raise-hand-queue.patch')

test('the request travels as a moderator-only control message and is relayed to CallView', () => {
	assert.match(patch, /\+\t\t\t\} else if \(message\.payload\.action === 'commonsLowerHand'\) \{/)
	assert.match(patch, /\+\t\tthis\._webRtc\.sendToAll\('control', sessionIds \? \{ action: 'commonsLowerHand', sessionIds \} : \{ action: 'commonsLowerHand' \}\)/)
	assert.match(patch, /\+\t\tthis\._webRtc\.on\('commonsLowerHand', this\._commonsHandleLowerHandBound\)/)
	assert.match(patch, /\+\t\t\tthis\._webRtc\.off\('commonsLowerHand', this\._commonsHandleLowerHandBound\)/)
	assert.equal(COMMONS_LOWER_HAND_ACTION, 'commonsLowerHand')
})

test('CallView subscribes for its lifetime, resolves the sender through the call model, and lowers via the normal path', () => {
	assert.match(patch, /\+\t\tlocalCallParticipantModel\.on\('commonsLowerHand', this\._commonsOnLowerHand\)/)
	assert.match(patch, /\+\t\tlocalCallParticipantModel\.off\('commonsLowerHand', this\._commonsOnLowerHand\)/)
	assert.match(patch, /callParticipantCollection\.get\(from\)\?\.attributes\.nextcloudSessionId \?\? from/)
	assert.match(patch, /\+\t\t\tlocalMediaModel\.toggleHandRaised\(false\)/)
})

test('the queue sits at the top of the sidebar drawer and only shows in a call', () => {
	const drawer = read('overlay/src/components/ChatParticipantsDrawer.vue')
	const queue = read('overlay/src/components/CommonsHandQueue.vue')
	assert.ok(drawer.indexOf('<CommonsHandQueue :token="token" />') < drawer.indexOf('class="commons-chat-drawer__panel"'))
	assert.match(queue, /v-if="queue\.length"/)
	assert.match(queue, /getters\.isInCall\(this\.token\)/)
	assert.match(queue, /v-if="entry\.isSelf \|\| canModerate"/)
	assert.match(queue, /v-if="canModerate && queue\.length > 1"/)
})

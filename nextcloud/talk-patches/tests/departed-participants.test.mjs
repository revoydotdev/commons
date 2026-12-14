import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { isDepartedPublicMember } from '../overlay/src/utils/departedParticipants.js'

const patch = readFileSync(new URL('../patches/0048-participants-drop-off-when-they-leave.patch', import.meta.url), 'utf8')

const PUBLIC = { type: 3 }
const GROUP = { type: 2 }
const ONE_TO_ONE = { type: 1 }
const member = (actorId, extra = {}) => ({ actorType: 'users', actorId, sessionIds: [], inCall: 0, ...extra })
const viewer = { actorId: 'me', sessionId: 'my-session' }

test('a public room hides a departed member', () => {
	assert.equal(isDepartedPublicMember(PUBLIC, member('alice'), viewer), true)
})

test('a group, private or one-to-one room keeps a departed member', () => {
	assert.equal(isDepartedPublicMember(GROUP, member('alice'), viewer), false)
	assert.equal(isDepartedPublicMember(ONE_TO_ONE, member('alice'), viewer), false)
	assert.equal(isDepartedPublicMember(undefined, member('alice'), viewer), false)
})

test('a connected or in-call member is kept in a public room', () => {
	assert.equal(isDepartedPublicMember(PUBLIC, member('alice', { sessionIds: ['s1'] }), viewer), false)
	assert.equal(isDepartedPublicMember(PUBLIC, member('alice', { inCall: 7 }), viewer), false)
})

test('the viewer is never hidden, by user id or by own session', () => {
	assert.equal(isDepartedPublicMember(PUBLIC, member('me'), viewer), false)
	assert.equal(isDepartedPublicMember(PUBLIC, member('me'), { actorId: 'me' }), false)
	assert.equal(isDepartedPublicMember(PUBLIC, { actorType: 'users', actorId: 'x', sessionIds: ['my-session'] }, viewer), false)
})

test('only logged-in members are affected; guests and invitees keep the other filters', () => {
	assert.equal(isDepartedPublicMember(PUBLIC, { actorType: 'guests', actorId: 'g', sessionIds: [], inCall: 0 }, viewer), false)
	assert.equal(isDepartedPublicMember(PUBLIC, { actorType: 'emails', actorId: 'e', sessionIds: [], inCall: 0 }, viewer), false)
})

test('users-left schedules the 3 s refetch instead of the 60 s one', () => {
	const start = patch.indexOf('function handleUsersLeft')
	assert.ok(start > 0, 'handleUsersLeft hunk present')
	const body = patch.slice(start, start + 600)
	assert.match(body, /\+\s*throttleFastUpdate\(\)/)
	assert.doesNotMatch(body, /\+\s*throttleLongUpdate\(\)/)
})

test('the Participants filter calls the public-room helper', () => {
	assert.match(patch, /\+\s*\.filter\(\(participant\) => !isDepartedPublicMember\(this\.\$store\.getters\.conversation\(this\.token\), participant, this\.actorStore\)\)/)
	assert.match(patch, /\+import \{ isDepartedPublicMember \} from '\.\.\/\.\.\/\.\.\/utils\/departedParticipants\.js'/)
})

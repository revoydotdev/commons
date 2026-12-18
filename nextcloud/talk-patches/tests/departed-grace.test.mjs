import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createPresenceTracker, DEPARTED_GRACE_MS } from '../overlay/src/utils/departedGrace.js'

const patch = readFileSync(new URL('../patches/0084-departed-grace-period.patch', import.meta.url), 'utf8')

const clock = (start = 0) => {
	const state = { t: start }
	return { state, now: () => state.t }
}

const connected = (attendeeId, extra = {}) => ({ attendeeId, actorType: 'guests', actorId: 'g', sessionIds: ['s1'], inCall: 0, ...extra })
const departed = (attendeeId, extra = {}) => ({ attendeeId, actorType: 'guests', actorId: 'g', sessionIds: [], inCall: 0, ...extra })

test('the default grace is 120 seconds', () => {
	assert.equal(DEPARTED_GRACE_MS, 120000)
})

test('a participant never seen present is not within grace', () => {
	const c = clock(1000)
	const tracker = createPresenceTracker({ now: c.now })
	assert.equal(tracker.isWithinGrace(departed(1)), false)
})

test('seen at t0, departed at t0+30s is within grace; at t0+121s it is not', () => {
	const c = clock(1000)
	const tracker = createPresenceTracker({ now: c.now })
	tracker.observe([connected(1)])
	c.state.t = 1000 + 30000
	assert.equal(tracker.isWithinGrace(departed(1)), true)
	c.state.t = 1000 + 121000
	assert.equal(tracker.isWithinGrace(departed(1)), false)
})

test('the boundary is inclusive at exactly graceMs', () => {
	const c = clock(0)
	const tracker = createPresenceTracker({ now: c.now })
	tracker.observe([connected(1)])
	c.state.t = DEPARTED_GRACE_MS
	assert.equal(tracker.isWithinGrace(departed(1)), true)
	c.state.t = DEPARTED_GRACE_MS + 1
	assert.equal(tracker.isWithinGrace(departed(1)), false)
})

test('seeing the participant present again resets the grace window', () => {
	const c = clock(0)
	const tracker = createPresenceTracker({ now: c.now })
	tracker.observe([connected(1)])
	c.state.t = 100000
	tracker.observe([connected(1)])
	c.state.t = 200000
	assert.equal(tracker.isWithinGrace(departed(1)), true)
	c.state.t = 221000
	assert.equal(tracker.isWithinGrace(departed(1)), false)
})

test('a participant in the call without a session counts as present', () => {
	const c = clock(0)
	const tracker = createPresenceTracker({ now: c.now })
	tracker.observe([{ attendeeId: 7, actorType: 'users', actorId: 'alice', sessionIds: [], inCall: 4 }])
	c.state.t = 10000
	assert.equal(tracker.isWithinGrace({ attendeeId: 7, actorType: 'users', actorId: 'alice', sessionIds: [], inCall: 0 }), true)
})

test('without attendeeId the key falls back to actorType/actorId', () => {
	const c = clock(0)
	const tracker = createPresenceTracker({ now: c.now })
	tracker.observe([{ actorType: 'users', actorId: 'bob', sessionIds: ['x'] }])
	c.state.t = 5000
	assert.equal(tracker.isWithinGrace({ actorType: 'users', actorId: 'bob', sessionIds: [] }), true)
	assert.equal(tracker.isWithinGrace({ actorType: 'users', actorId: 'carol', sessionIds: [] }), false)
})

test('a custom graceMs is honoured', () => {
	const c = clock(0)
	const tracker = createPresenceTracker({ graceMs: 1000, now: c.now })
	tracker.observe([connected(1)])
	c.state.t = 1500
	assert.equal(tracker.isWithinGrace(departed(1)), false)
})

test('the component filters call isWithinGrace on the guest and member filters', () => {
	const lines = patch.split('\n').filter((line) => line.startsWith('+') && line.includes('isWithinGrace'))
	assert.equal(lines.length, 2)
	assert.ok(lines.some((line) => line.includes('ATTENDEE.ACTOR_TYPE.GUESTS')), 'guest filter')
	assert.ok(lines.some((line) => line.includes('isDepartedPublicMember')), 'member filter')
})

test('the patch imports the grace helper and clears the tick interval', () => {
	assert.match(patch, /\+import \{ createPresenceTracker \} from '\.\.\/\.\.\/\.\.\/utils\/departedGrace\.js'/)
	assert.match(patch, /\+\s*clearInterval\(this\.commonsTickTimer\)/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	VISIBLE_TIERS,
	filterSidebarParticipants,
	sidebarVisible,
} from '../overlay/src/utils/projectTierVisibility.js'

const mk = (attendeeId, commonsTier, inCall) => ({ attendeeId, commonsTier, inCall })
const list = [
	mk(1, 'admin', 0),
	mk(2, 'chair', 0),
	mk(3, 'active', 0),
	mk(4, 'observer', 0),
	mk(5, null, 0),
	mk(6, undefined, 0),
	mk(7, 'observer', 7),
	mk(8, undefined, 1),
	mk(9, 'observer'),
]
const ids = (l) => l.map((p) => p.attendeeId)

test('undefined conversation yields an empty list', () => {
	assert.deepEqual(filterSidebarParticipants(undefined, list), [])
	assert.deepEqual(filterSidebarParticipants(null, list), [])
})

test('non-project room or missing flag returns the same array', () => {
	assert.equal(filterSidebarParticipants({ commonsProjectRoom: false }, list), list)
	assert.equal(filterSidebarParticipants({}, list), list)
	assert.equal(filterSidebarParticipants({ commonsProjectRoom: 'true' }, list), list)
})

test('project room keeps admin/chair/active and anyone in call', () => {
	assert.deepEqual(ids(filterSidebarParticipants({ commonsProjectRoom: true }, list)), [1, 2, 3, 7, 8])
})

test('missing commonsTier is hidden unless in call', () => {
	assert.equal(sidebarVisible(mk(1, undefined, 0)), false)
	assert.equal(sidebarVisible(mk(1, null, undefined)), false)
	assert.equal(sidebarVisible(mk(1, undefined, 4)), true)
	assert.equal(sidebarVisible(undefined), false)
})

test('observer becomes visible once in call, and tier list is fixed', () => {
	assert.equal(sidebarVisible(mk(1, 'observer', 0)), false)
	assert.equal(sidebarVisible(mk(1, 'observer', 3)), true)
	assert.deepEqual(VISIBLE_TIERS, ['admin', 'chair', 'active'])
})

test('does not mutate input', () => {
	const copy = JSON.stringify(list)
	filterSidebarParticipants({ commonsProjectRoom: true }, list)
	assert.equal(JSON.stringify(list), copy)
})

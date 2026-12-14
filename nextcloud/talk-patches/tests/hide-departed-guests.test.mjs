import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0038-hide-departed-guests.patch', import.meta.url), 'utf8')

test('guests are listed only while connected or in the call', () => {
  assert.match(patch, /\+\s*\.filter\(\(participant\) => !\(participant\.actorType === ATTENDEE\.ACTOR_TYPE\.GUESTS && !participant\.sessionIds\?\.length && !participant\.inCall\)\)/)
  assert.match(patch, /\+\+\+ b\/src\/components\/RightSidebar\/Participants\/ParticipantsTab\.vue/)
})

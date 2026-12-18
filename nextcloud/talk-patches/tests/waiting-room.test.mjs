import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0037-waiting-room.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('signed-in participants skip the Waiting Room; guests do not', () => {
  assert.match(added, /private function commonsWaitingRoom\(int \$permissions\): int \{/)
  assert.match(added, /getActorType\(\) === Attendee::ACTOR_USERS\) \{\s*\+\s*return \$permissions \| Attendee::PERMISSIONS_LOBBY_IGNORE;/)
  // Both the tier-policy path and the upstream path go through it.
  assert.match(added, /return \$this->commonsWaitingRoom\(\$d\['permissions'\]\);/)
  assert.match(added, /return \$this->commonsWaitingRoom\(\$permissions\);/)
})

test('a guest names themselves before the Waiting Room, and nameless guests are not listed', () => {
  assert.match(added, /<GuestWelcomeWindow v-if="needsGuestName" :token="token" \/>/)
  assert.match(added, /<WaitingRoomNotices v-else :token="token" \/>/)
  assert.match(added, /actorStore\.isActorGuest && !actorStore\.displayName/)
  assert.match(added, /!\(participant\.actorType === ATTENDEE\.ACTOR_TYPE\.GUESTS && !participant\.displayName && !participant\.inCall\)/)
})

test('waiting and admitted notices; admitted guests join with video', () => {
  assert.match(added, /'You are in the Waiting Room'/)
  assert.match(added, /'You have been admitted'/)
  assert.match(added, /joinCall\(props\.token, \{ withVideo: true \}\)/)
  assert.match(added, /if \(withVideo\) \{\s*\+\s*options\.videoOn = true/)
  // Recording consent still goes through the device check.
  assert.match(added, /needsConsent[\s\S]*emit\('talk:media-settings:show'\)/)
})

test('"lobby" is called the Waiting Room, and moderators get a labelled Admit button', () => {
  for (const s of ["'Skip the Waiting Room'", "'Turn off Waiting Room'", "'in the Waiting Room'", "'Move back to the Waiting Room'", "'Admit'"]) {
    assert.ok(added.includes(s), s)
  }
  const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')
  assert.match(removed, /'Skip the lobby'/)
  assert.doesNotMatch(added, /t\('spreed', '[^']*\blobby\b/i)
})

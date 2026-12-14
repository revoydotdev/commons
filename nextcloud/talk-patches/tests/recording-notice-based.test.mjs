import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0025-recording-notice-based-bottom-bar.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('server start and auto-start no longer require pre-join consent', () => {
  assert.match(removed, /getRecordingConsent\(\) !== RecordingService::CONSENT_REQUIRED_YES\) \{/)
  assert.doesNotMatch(added, /CONSENT_REQUIRED_YES/)
  assert.match(added, /\|\| \$status !== Room::RECORDING_AUDIO\) \{/)
})

test('the button does not depend on the consent flag and sits in the bottom bar only', () => {
  assert.match(removed, /recordingConsent === CALL\.RECORDING_CONSENT\.ENABLED/)
  assert.match(removed, /<CallRecordingToggle v-if="isInCall"/)
  assert.match(added, /<CallRecordingToggle v-if="!isSidebar" :token="token" \/>/)
})

test('a concurrent start refetches the room instead of reporting a failure', () => {
  assert.match(added, /error === 'recording'/)
  assert.match(added, /dispatch\('fetchConversation', \{ token \}\)/)
})

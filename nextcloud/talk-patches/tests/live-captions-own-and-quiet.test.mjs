import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0041-live-captions-own-and-quiet.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('the local participant re-emits captions addressed to its own session', () => {
  assert.ok(patch.includes('+++ b/src/utils/webrtc/models/LocalCallParticipantModel.js'))
  assert.match(added, /this\._webRtc\.on\('transcript', this\._handleTranscriptBound\)/)
  assert.match(added, /this\._webRtc\.off\('transcript', this\._handleTranscriptBound\)/)
  // Only captions whose speaker is this session, never other people's.
  assert.match(added, /this\.get\('peerId'\) !== data\.id/)
})

test('the caption renderer listens to the local participant and unsubscribes on unmount', () => {
  assert.ok(patch.includes('+++ b/src/components/CallView/shared/LiveTranscriptionRenderer.vue'))
  assert.match(added, /localCallParticipantModel\.on\('transcript', this\.handleLocalTranscript\)/)
  assert.match(added, /localCallParticipantModel\.off\('transcript', this\.handleLocalTranscript\)/)
  // The speaker's own block needs their name and avatar, which the local model does not carry.
  assert.match(added, /actorStore\.displayName/)
})

test('no join or leave chime for internal clients such as the transcription service', () => {
  assert.ok(patch.includes('+++ b/src/utils/webrtc/webrtc.js'))
  assert.match(added, /if \(!user\.internal\) \{\n\+\t\t\tplayJoinSound = true/)
  assert.match(added, /get\('internal'\)/)
  assert.match(added, /callParticipantCollection\.remove\(sessionId\) && !isInternal/)
})

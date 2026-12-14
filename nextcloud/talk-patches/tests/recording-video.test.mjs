import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0027-recording-video.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('automatic and manual recordings are video, and the server accepts only video', () => {
  assert.match(added, /recordingService->start\(\$room, Room::RECORDING_VIDEO, \$owner, \$participant\)/)
  assert.match(added, /\|\| \$status !== Room::RECORDING_VIDEO\) \{/)
  assert.match(added, /callRecording: CALL\.RECORDING\.VIDEO \}\)/)
  assert.match(added, /callRecording: CALL\.RECORDING\.VIDEO,/)
  assert.doesNotMatch(added, /RECORDING_AUDIO|RECORDING\.AUDIO\b/)
})

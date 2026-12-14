import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0035-no-one-hour-call-notice.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('the one-hour call notice never fires', () => {
  assert.match(removed, /this\.showCallDurationHint\(\)/)
  assert.doesNotMatch(added, /showCallDurationHint/)
  assert.match(added, /callTime\(\) \{\},/)
})

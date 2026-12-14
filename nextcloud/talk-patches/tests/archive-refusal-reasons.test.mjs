import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0030-archive-refusal-reasons.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('every archive refusal logs its reason before throwing', () => {
  assert.match(added, /recording_archive_owner is not set/)
  assert.match(added, /Admin\/Meeting Recordings not found for \{owner\}/)
  assert.match(added, /Recording archive unusable for \{owner\}: \{class\}, permissions \{perms\}/)
})

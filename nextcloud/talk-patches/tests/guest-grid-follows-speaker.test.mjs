import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0044-guest-grid-follows-speaker.patch', import.meta.url), 'utf8')

test('patch targets VideosGrid.vue', () => {
  assert.match(patch, /\+\+\+ b\/src\/components\/CallView\/Grid\/VideosGrid\.vue/)
})

test('guests are no longer excluded from dynamic tile order', () => {
  assert.match(patch, /^-\s*if \(this\.isGuestNonModerator \|\| this\.devMode\) \{$/m)
  assert.match(patch, /^\+\s*if \(this\.devMode\) \{$/m)
})

test('the unused isGuestNonModerator computed is removed', () => {
  assert.match(patch, /^-\s*isGuestNonModerator\(\) \{$/m)
  assert.doesNotMatch(patch, /^\+.*isGuestNonModerator/m)
})

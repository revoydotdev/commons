import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0032-call-view-stripe-and-share-errors.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('a screen share switches to speaker view without saving it as the room preference', () => {
  assert.match(added, /persist\?: boolean/)
  assert.match(added, /if \(persist\) \{\n\+\t+BrowserStorage\.setItem\(`callprefs-\$\{token\}-isgrid2`/)
  assert.match(added, /isGrid: false, isStripeOpen: false, clearLast: false, persist: false \}\)/)
  // the polluted key is abandoned, and a share left running by the last call is forgotten on join
  assert.match(added, /BrowserStorage\.getItem\(`callprefs-\$\{conversation\.token\}-isgrid2`\)/)
  assert.match(added, /this\.presentationStarted = false/)
})

test('the stripe leaves out the participant shown in the main view', () => {
  assert.match(added, /commonsMainPeerId\(\) \{/)
  assert.match(added, /:commonsMainPeerId="commonsMainPeerId"/)
  assert.match(added, /return this\.commonsOrderedVideosAll\.filter\(\(model\) => !this\.commonsHidesFromStripe\(model\)\)/)
  assert.match(added, /return this\.callParticipantModels\.filter\(\(model\) => !this\.commonsHidesFromStripe\(model\)\)/)
  // screens or the local camera in the main view hide nobody
  assert.match(added, /if \(this\.showLocalVideo \|\| this\.showLocalScreen/)
})

test('the "fewer than two videos" rule still counts everyone', () => {
  assert.match(added, /\(this\.devMode \? this\.videos\.length : this\.callParticipantModels\.length\) <= 1 && !this\.screens\.length/)
})

test('screen share failures name their cause and are logged', () => {
  for (const name of ['NotReadableError', 'NotFoundError', 'AbortError', 'InvalidStateError', 'NotSupportedError']) {
    assert.match(added, new RegExp(`case '${name}':`))
  }
  assert.match(added, /\(err\.name \? ' \(' \+ err\.name \+ '\)' : ''\)/)
  assert.match(added, /console\.error\('\[Commons\] screen share failed:'/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0028-simulcast-full-rate-tiles.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('up to the ceiling every tile gets the top layer, so promotion never switches layers', () => {
  assert.match(added, /const FULL_RATE_MAX_REMOTE = 8/)
  assert.match(added, /if \(this\.callParticipantModels\.length <= FULL_RATE_MAX_REMOTE\) \{\s*\n\+\s*callParticipantModel\.setSimulcastVideoQuality\(SIMULCAST\.HIGH, SIMULCAST\.HIGH\)\s*\n\+\s*return/)
})

test('above the ceiling thumbnails get medium instead of low, and a size change re-evaluates all tiles', () => {
  assert.match(removed, /setSimulcastVideoQuality\(SIMULCAST\.LOW, SIMULCAST\.HIGH\)/)
  assert.match(added, /setSimulcastVideoQuality\(SIMULCAST\.MEDIUM, SIMULCAST\.HIGH\)/)
  assert.match(added, /crossing the full-rate ceiling[\s\S]*?this\.adjustSimulcastQuality\(\)/)
})

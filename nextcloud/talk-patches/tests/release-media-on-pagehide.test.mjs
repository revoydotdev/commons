import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0039-release-media-on-pagehide.patch', import.meta.url), 'utf8')

test('camera and microphone tracks are stopped on pagehide, not beforeunload', () => {
  assert.match(patch, /\+\+\+ b\/src\/utils\/webrtc\/MediaDevicesManager\.js/)
  assert.match(patch, /\+\s*window\.addEventListener\('pagehide', \(\) => \{\s*\+\s*this\._tracks\.slice\(\)\.forEach\(\(track\) => \{\s*\+\s*try \{\s*\+\s*track\.stop\(\)/)
  assert.doesNotMatch(patch, /\+.*addEventListener\('beforeunload'/)
})

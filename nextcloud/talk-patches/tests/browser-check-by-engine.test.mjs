import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0049-browser-check-by-engine.patch', import.meta.url), 'utf8')
const series = readFileSync(new URL('../patches/series', import.meta.url), 'utf8')

test('support is also granted by engine plus WebRTC', () => {
  assert.match(patch, /\+\+\+ b\/src\/utils\/browserCheck\.ts/)
  assert.match(patch, /\+export const isModernEngineWithWebRtc = \['Blink', 'WebKit', 'Gecko'\]\.includes\(engineName \?\? ''\) && hasWebRtc/)
  assert.match(patch, /\+\s*&& typeof window\.RTCPeerConnection === 'function'/)
  assert.match(patch, /\+\s*&& typeof navigator\.mediaDevices\?\.getUserMedia === 'function'/)
  assert.match(patch, /\+\s*\|\| \(!blockCalls && isModernEngineWithWebRtc\)/)
})

test('blockCalls itself is unchanged and still blocks old browsers', () => {
  assert.match(patch, /blockCalls = \(isFirefox && majorVersion < 52\)/)
})

test('0049 applies after 0047 (same file)', () => {
  const lines = series.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  assert.ok(lines.indexOf('0049-browser-check-by-engine.patch') > lines.indexOf('0047-firefox-parity.patch'))
})

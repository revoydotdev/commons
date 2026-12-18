import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0033-recording-manual-only.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('calls never start recording by themselves', () => {
  assert.match(added, /Commons 0033: no automatic start/)
  assert.match(added, /if \(true\) \{\n\+\t+return;/)
})

test('archive filenames use a regex that compiles and strips slashes, backslashes and control characters', () => {
  assert.match(removed, /preg_replace\('\/\[/)
  const m = added.match(/preg_replace\('(#\[[^']+#u)'/)
  assert.ok(m, 'new pattern present')
  // PHP single quotes turn \\\\ into \\ ; JS needs the same unescaping before compiling
  const src = m[1].replace(/\\\\/g, '\\').slice(1, -2)
  const re = new RegExp(src.replace(/\\x7F/, '\\x7F'), 'gu')
  assert.equal('Admin / Ch\\at\x01x – Chat'.replace(re, '-'), 'Admin - Ch-at-x – Chat')
})

test('the group setting is relabelled as permission, not automation', () => {
  assert.match(removed, /'Automatically record'/)
  assert.match(added, /'Allow recording'/)
  assert.match(added, /Calls are not recorded automatically/)
})

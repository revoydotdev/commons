import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0036-public-link-is-group-chat.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('the public link dialog describes the group chat itself, with no lobby and no separate room', () => {
  assert.match(added, /They join this conversation itself, so they are in the same calls as the members\./)
  assert.match(added, /guests can read this chat\\'s history and see files shared in it/)
  assert.match(removed, /Create a separate public conversation/)
  assert.match(removed, /wait in the lobby/)
  assert.match(removed, /Open public conversation/)
  assert.doesNotMatch(added, /lobby/i)
})

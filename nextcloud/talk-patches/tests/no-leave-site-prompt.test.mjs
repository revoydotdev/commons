import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0040-no-leave-site-prompt.patch', import.meta.url), 'utf8')

test('no Talk entry point asks "Leave site?" any more', () => {
  for (const f of ['src/App.vue', 'src/views/FilesSidebarCallView.vue', 'src/FloatingCallOverlay.vue', 'src/FilesSidebarTabApp.vue', 'src/PublicShareSidebar.vue']) {
    assert.ok(patch.includes(`+++ b/${f}`), f)
  }
  const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')
  const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
  assert.equal((removed.match(/event\.preventDefault\(\)/g) || []).length, 5)
  assert.doesNotMatch(added, /preventDefault/)
})

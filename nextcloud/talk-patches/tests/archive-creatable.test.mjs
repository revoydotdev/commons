import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0029-archive-folder-creatable-check.patch', import.meta.url), 'utf8')

test('the archive check uses a method Folder actually has', () => {
  assert.match(patch, /^-.*\$folder->isWritable\(\)/m)
  assert.match(patch, /^\+.*!\$folder instanceof Folder \|\| !\$folder->isCreatable\(\)\) \{/m)
})

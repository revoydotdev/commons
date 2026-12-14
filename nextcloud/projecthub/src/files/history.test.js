import { describe, it, expect, vi, beforeEach } from 'vitest'

const d = vi.hoisted(() => ({ calls: [], tree: {}, trash: null }))
vi.mock('./dav.js', () => ({
  list: async (uid, mount, path) => {
    if (!(path in d.tree)) return { entries: [], exists: false }
    return { exists: true, entries: d.tree[path].map((name) => ({ name })) }
  },
  move: async (...a) => { d.calls.push(['move', ...a.slice(2)]) },
  remove: async (...a) => { d.calls.push(['remove', a[2]]) },
  mkdirs: async (...a) => { d.calls.push(['mkdirs', a[2]]) },
  findInTrash: async (uid, mount, path) => { d.calls.push(['find', path]); return d.trash },
  restoreFromTrash: async (uid, item) => { d.calls.push(['restore', item.href]) },
}))

import * as H from './history.js'

beforeEach(() => { d.calls = []; d.tree = {}; d.trash = null; sessionStorage.clear() })

describe('history', () => {
  it('newest first; undo targets the newest change not yet undone', () => {
    const a = H.makeEntry('newfolder', { path: 'A' }, 1)
    const b = H.makeEntry('rename', { from: 'x.txt', to: 'y.txt' }, 2)
    const list = [b, a]
    expect(H.nextUndo(list)).toBe(b)
    b.undone = true
    expect(H.nextUndo(list)).toBe(a)
    a.undone = true
    expect(H.nextUndo(list)).toBe(null)
  })

  it('persists per user and project for the session, capped', () => {
    const many = Array.from({ length: H.MAX_ENTRIES + 5 }, (_, i) => H.makeEntry('upload', { path: `f${i}` }, i))
    H.save('alice', 7, many)
    expect(H.load('alice', 7)).toHaveLength(H.MAX_ENTRIES)
    expect(H.load('alice', 8)).toEqual([])
    expect(H.load('bob', 7)).toEqual([])
  })

  it('describes changes in plain words', () => {
    expect(H.describe({ kind: 'rename', from: 'D/a.txt', to: 'D/b.txt' })).toBe('Renamed “a.txt” to “b.txt”')
    expect(H.describe({ kind: 'move', from: 'a.txt', to: 'Docs/a.txt' })).toBe('Moved “a.txt” to /Docs')
    expect(H.describe({ kind: 'delete', path: 'Docs/old.pdf' })).toBe('Deleted “old.pdf”')
  })

  it('undoes a rename by moving it back, only if the old name is free', async () => {
    d.tree = { D: ['b.txt'] }
    await H.undo('alice', 'Team', { kind: 'rename', from: 'D/a.txt', to: 'D/b.txt' })
    expect(d.calls).toContainEqual(['move', 'D/b.txt', 'D/a.txt'])
    d.calls = []; d.tree = { D: ['a.txt', 'b.txt'] }
    await expect(H.undo('alice', 'Team', { kind: 'rename', from: 'D/a.txt', to: 'D/b.txt' })).rejects.toThrow(/already in its old place/)
    expect(d.calls.some((c) => c[0] === 'move')).toBe(false)
  })

  it('undoes a new folder only while it is empty', async () => {
    d.tree = { '': ['New'], New: ['x'] }
    await expect(H.undo('alice', 'Team', { kind: 'newfolder', path: 'New' })).rejects.toThrow(/no longer empty/)
    d.tree.New = []
    await H.undo('alice', 'Team', { kind: 'newfolder', path: 'New' })
    expect(d.calls).toEqual([['remove', 'New']])
  })

  it('undoes an upload by deleting the uploaded file', async () => {
    d.tree = { Up: ['f.pdf'] }
    await H.undo('alice', 'Team', { kind: 'upload', path: 'Up/f.pdf' })
    expect(d.calls).toEqual([['remove', 'Up/f.pdf']])
  })

  it('undoes a delete by restoring from the trash, never over a reused name', async () => {
    d.tree = { '': [] }
    d.trash = { href: '/remote.php/dav/trashbin/alice/trash/old.pdf.d123' }
    await H.undo('alice', 'Team', { kind: 'delete', path: 'old.pdf' })
    expect(d.calls).toEqual([['find', 'old.pdf'], ['restore', d.trash.href]])
    d.calls = []; d.tree = { '': ['old.pdf'] }
    await expect(H.undo('alice', 'Team', { kind: 'delete', path: 'old.pdf' })).rejects.toThrow(/already there/)
    d.tree = { '': [] }; d.trash = null
    await expect(H.undo('alice', 'Team', { kind: 'delete', path: 'old.pdf' })).rejects.toThrow(/no longer in the trash/)
  })
})

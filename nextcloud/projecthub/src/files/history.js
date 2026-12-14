// Session history of file changes made in the project explorer, with undo.
//
// Every successful rename, move, new folder, upload and delete is recorded for
// the current browser session (sessionStorage, per user and project). Undo
// always takes the most recent change that has not been undone yet, so changes
// unwind newest to oldest, and each inverse is checked before it is sent:
//   rename / move -> move it back, if the old name is still free
//   new folder    -> delete it (to the trash) if it is still empty
//   upload        -> delete the uploaded file (to the trash; Versions keeps history)
//   delete        -> restore the newest trash item from that original location
// Nothing here can overwrite: moves send Overwrite: F and restores fail if the
// original path has been reused.
import * as dav from './dav.js'
import { baseName, parentPath } from './paths.js'

export const MAX_ENTRIES = 50

function key(uid, projectId) {
  return `projecthub.history.${uid}.${projectId}`
}

export function load(uid, projectId) {
  try {
    const v = JSON.parse(sessionStorage.getItem(key(uid, projectId)) || '[]')
    return Array.isArray(v) ? v : []
  } catch { return [] }
}

export function save(uid, projectId, entries) {
  try { sessionStorage.setItem(key(uid, projectId), JSON.stringify(entries.slice(0, MAX_ENTRIES))) } catch { /* private mode */ }
}

let seq = 0
/** New entry, newest first. kind: rename|move|newfolder|upload|delete. */
export function makeEntry(kind, fields, now = Date.now()) {
  return { id: `${now}-${++seq}`, kind, at: now, undone: false, error: '', ...fields }
}

/** The change Undo would revert next, or null. */
export function nextUndo(entries) {
  return entries.find((e) => !e.undone) || null
}

const q = (s) => `“${s}”`
export function describe(e) {
  switch (e.kind) {
    case 'rename': return `Renamed ${q(baseName(e.from))} to ${q(baseName(e.to))}`
    case 'move': return `Moved ${q(baseName(e.from))} to /${parentPath(e.to)}`
    case 'newfolder': return `Created folder ${q(baseName(e.path))}`
    case 'upload': return `Uploaded ${q(baseName(e.path))}`
    case 'newfile': return `Created ${q(baseName(e.path))}`
    case 'delete': return `Deleted ${q(baseName(e.path))}`
    default: return 'Change'
  }
}

class UndoError extends Error {}

async function exists(uid, mount, path) {
  const r = await dav.list(uid, mount, parentPath(path))
  return r.entries.some((x) => x.name === baseName(path))
}

/** Perform the inverse of `e`. Throws UndoError with a user-facing message when it is not safe. */
export async function undo(uid, mount, e) {
  if (e.kind === 'rename' || e.kind === 'move') {
    if (!(await exists(uid, mount, e.to))) throw new UndoError(`${q(baseName(e.to))} is no longer there.`)
    if (await exists(uid, mount, e.from)) throw new UndoError(`Something named ${q(baseName(e.from))} is already in its old place.`)
    await dav.mkdirs(uid, mount, parentPath(e.from))
    await dav.move(uid, mount, e.to, e.from)
  } else if (e.kind === 'newfolder') {
    const r = await dav.list(uid, mount, e.path)
    if (!r.exists) throw new UndoError('That folder is already gone.')
    if (r.entries.length) throw new UndoError('That folder is no longer empty, so it was left in place.')
    await dav.remove(uid, mount, e.path)
  } else if (e.kind === 'upload' || e.kind === 'newfile') {
    if (!(await exists(uid, mount, e.path))) throw new UndoError('That file is already gone.')
    await dav.remove(uid, mount, e.path)
  } else if (e.kind === 'delete') {
    if (await exists(uid, mount, e.path)) throw new UndoError(`Something named ${q(baseName(e.path))} is already there.`)
    const item = await dav.findInTrash(uid, mount, e.path)
    if (!item) throw new UndoError('It is no longer in the trash.')
    await dav.restoreFromTrash(uid, item)
  } else {
    throw new UndoError('This change cannot be undone.')
  }
}

export function isUndoError(err) { return err instanceof UndoError }

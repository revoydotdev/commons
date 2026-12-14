// Pure helpers for the project file explorer: paths, names, sorting, merging.
// Paths are relative to the project's group folder mount ('' is the root).

export function joinPath(...parts) {
  return parts.filter((p) => p !== '' && p != null).join('/').replace(/\/+/g, '/')
}

export function parentPath(path) {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export function baseName(path) {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** Percent-encode each segment, keeping the slashes. */
export function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/')
}

/** [{name, path}] for the breadcrumb bar, starting with the project root. */
export function crumbs(path, rootLabel = 'Files - Folders') {
  const out = [{ name: rootLabel, path: '' }]
  let acc = ''
  for (const seg of path.split('/').filter(Boolean)) {
    acc = joinPath(acc, seg)
    out.push({ name: seg, path: acc })
  }
  return out
}

/** Names never start with a period (those are hidden files). ".env" -> "env". */
export function stripLeadingDots(name) {
  return String(name ?? '').replace(/^[.\s]+/, '')
}

/** Reason a file or folder name is not allowed, or '' when it is fine. */
export function nameProblem(name) {
  const n = String(name ?? '').trim()
  if (n === '') return 'Enter a name.'
  if (/^\.+$/.test(n)) return "That name can't be used."
  if (/[\\/\x00-\x1F]/.test(n)) return 'Names cannot contain slashes or control characters.'
  if (n.length > 255) return 'That name is too long.'
  return ''
}

/** "report.pdf" taken => "report (2).pdf", then "(3)" ... */
export function uniqueName(name, taken) {
  const set = new Set(taken)
  if (!set.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!set.has(candidate)) return candidate
  }
}

/** Folders always first; then by key. Returns a new array. */
export function sortEntries(entries, key = 'name', dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1
  const cmp = (a, b) => {
    if (key === 'modified') return ((a.mtime ?? 0) - (b.mtime ?? 0)) || a.name.localeCompare(b.name)
    if (key === 'size') return ((a.size ?? 0) - (b.size ?? 0)) || a.name.localeCompare(b.name)
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  }
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return sign * cmp(a, b)
  })
}

/** Internal folders that stay out of the listing (attachment copies, WebDAV scratch). */
const SYSTEM_DOT_FOLDERS = new Set(['.Message Board Files', '.attachments'])

/**
 * Only real WebDAV entries are folders and files. Wiki pages live in the Wiki tool.
 * Internal dot-folders are dropped; any other dotted name is shown without its
 * leading period (`label`), the real `name` and `path` are unchanged.
 */
export function viewEntries(path, real) {
  return real
    .filter((e) => !SYSTEM_DOT_FOLDERS.has(e.name))
    .map((e) => (e.name.startsWith('.') ? { ...e, label: stripLeadingDots(e.name) || e.name } : e))
}

/** Kind for icon and open behaviour. */
export function entryKind(e) {
  if (e.isDir) return 'folder'
  if (e.wiki) return 'doc'
  const m = String(e.mime || '').toLowerCase()
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('audio/')) return 'audio'
  if (m.startsWith('video/')) return 'video'
  if (/spreadsheet|excel|csv/.test(m)) return 'sheet'
  if (/presentation|powerpoint/.test(m)) return 'presentation'
  if (/zip|tar|gzip|rar|7z|compress|archive/.test(m)) return 'archive'
  if (m.startsWith('text/') || /word|opendocument\.text|rtf/.test(m)) return 'doc'
  return 'file'
}

/** Viewer opens these inside Files (Office through Collabora); everything else downloads. */
export function opensInViewer(e) {
  const m = String(e.mime || '').toLowerCase()
  return !e.isDir && !e.wiki && (
    /^(image|video|audio)\//.test(m) || m === 'application/pdf' || m.startsWith('text/')
    || /officedocument|msword|ms-excel|ms-powerpoint|opendocument/.test(m)
  )
}

export function hasPreview(e) {
  const k = entryKind(e)
  return !e.isDir && !e.wiki && e.fileId != null && ['image', 'pdf', 'doc', 'sheet', 'presentation'].includes(k)
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

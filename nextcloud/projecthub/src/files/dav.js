// WebDAV client for the project file explorer. Everything runs as the logged-in
// user through /remote.php/dav, so group folder ACLs apply. No extra dependency:
// the protocol surface needed (PROPFIND, MKCOL, MOVE, DELETE, PUT, chunked v2)
// is small and stable on Nextcloud 34.
import axios from '@nextcloud/axios'
import { generateRemoteUrl } from '@nextcloud/router'
import { encodePath, joinPath } from './paths.js'

export const CHUNK_SIZE = 10 * 1024 * 1024

const PROPFIND_BODY = `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:prop><d:getlastmodified/><d:getcontentlength/><d:getcontenttype/><d:resourcetype/><oc:fileid/><oc:permissions/></d:prop>
</d:propfind>`

/** Absolute DAV URL for a path under the user's files, mount included. */
export function fileUrl(uid, mount, path = '') {
  const rel = joinPath(mount, path)
  return `${generateRemoteUrl(`dav/files/${encodeURIComponent(uid)}`)}/${encodePath(rel)}`.replace(/\/$/, '')
}

const NS_D = 'DAV:'
const NS_OC = 'http://owncloud.org/ns'

function text(el, ns, name) {
  const n = el.getElementsByTagNameNS(ns, name)[0]
  return n ? n.textContent : null
}

/**
 * Parse a Depth:1 multistatus into {self, entries}; `self` is the listed folder.
 * `mountPrefix` is the decoded "<mount>/" prefix to strip from hrefs.
 */
export function parseListing(xml, uid, mount, selfPath) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const marker = `/dav/files/${uid}/`
  const out = []
  let self = null
  for (const r of Array.from(doc.getElementsByTagNameNS(NS_D, 'response'))) {
    const href = text(r, NS_D, 'href') || ''
    const decoded = decodeURIComponent(href.replace(/^https?:\/\/[^/]+/, ''))
    const at = decoded.indexOf(marker)
    if (at < 0) continue
    let rel = decoded.slice(at + marker.length).replace(/\/$/, '')
    if (mount && rel === mount) rel = ''
    else if (mount && rel.startsWith(mount + '/')) rel = rel.slice(mount.length + 1)
    const isSelf = rel === selfPath
    const isDir = r.getElementsByTagNameNS(NS_D, 'collection').length > 0
    const perms = text(r, NS_OC, 'permissions') || ''
    const mtime = Date.parse(text(r, NS_D, 'getlastmodified') || '')
    const size = Number(text(r, NS_D, 'getcontentlength'))
    const fileId = text(r, NS_OC, 'fileid')
    const item = {
      name: rel.slice(rel.lastIndexOf('/') + 1),
      path: rel,
      isDir,
      mime: isDir ? 'httpd/unix-directory' : (text(r, NS_D, 'getcontenttype') || ''),
      size: Number.isFinite(size) ? size : 0,
      mtime: Number.isFinite(mtime) ? mtime : 0,
      fileId: fileId != null && fileId !== '' ? Number(fileId) : null,
      canCreate: /[CK]/.test(perms),
      canDelete: perms.includes('D'),
      canRename: perms.includes('NV') || perms.includes('N'),
    }
    if (isSelf) self = item
    else out.push(item)
  }
  return { self, entries: out }
}

/** @returns {Promise<{entries:Array, self:?object, exists:boolean}>} 404 gives exists=false. */
export async function list(uid, mount, path) {
  try {
    const r = await axios.request({
      method: 'PROPFIND',
      url: fileUrl(uid, mount, path),
      headers: { Depth: '1', 'Content-Type': 'application/xml' },
      data: PROPFIND_BODY,
      responseType: 'text',
      transformResponse: (d) => d,
    })
    return { ...parseListing(r.data, uid, mount, path), exists: true }
  } catch (e) {
    if (e?.response?.status === 404) return { entries: [], self: null, exists: false }
    throw e
  }
}

export function mkdir(uid, mount, path) {
  return axios.request({ method: 'MKCOL', url: fileUrl(uid, mount, path) })
}

/** MKCOL each missing ancestor, ignoring "already exists" (405). */
export async function mkdirs(uid, mount, path) {
  let acc = ''
  for (const seg of path.split('/').filter(Boolean)) {
    acc = joinPath(acc, seg)
    try {
      await mkdir(uid, mount, acc)
    } catch (e) {
      if (e?.response?.status !== 405) throw e
    }
  }
}

export function move(uid, mount, from, to) {
  return axios.request({
    method: 'MOVE',
    url: fileUrl(uid, mount, from),
    headers: { Destination: fileUrl(uid, mount, to), Overwrite: 'F' },
  })
}

/** DELETE moves the item to the trash bin when the trashbin app is enabled. */
export function remove(uid, mount, path) {
  return axios.request({ method: 'DELETE', url: fileUrl(uid, mount, path) })
}

/**
 * Upload one File to `destPath`. Small files use a single PUT; larger ones use
 * Nextcloud chunked upload v2 (MKCOL uploads/<id>, PUT 00001.., MOVE .file).
 * `onProgress(fraction)` is called with 0..1.
 */
export async function upload(uid, mount, file, destPath, { onProgress = () => {}, signal, chunkSize = CHUNK_SIZE } = {}) {
  const dest = fileUrl(uid, mount, destPath)
  if (file.size <= chunkSize) {
    await axios.request({
      method: 'PUT', url: dest, data: file, signal,
      // If-None-Match: * makes the server answer 412 rather than replace a same-named file.
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'If-None-Match': '*' },
      onUploadProgress: (e) => e.total && onProgress(e.loaded / e.total),
    })
    onProgress(1)
    return
  }
  const id = `web-file-upload-${Math.random().toString(36).slice(2)}-${Date.now()}`
  const base = generateRemoteUrl(`dav/uploads/${encodeURIComponent(uid)}`) + `/${id}`
  const common = { Destination: dest, 'OC-Total-Length': String(file.size) }
  await axios.request({ method: 'MKCOL', url: base, headers: common, signal })
  try {
    const total = Math.ceil(file.size / chunkSize)
    for (let i = 0; i < total; i++) {
      const blob = file.slice(i * chunkSize, Math.min(file.size, (i + 1) * chunkSize))
      await axios.request({
        method: 'PUT', url: `${base}/${String(i + 1).padStart(5, '0')}`, data: blob, signal, headers: common,
        onUploadProgress: (e) => onProgress((i * chunkSize + e.loaded) / file.size),
      })
    }
    await axios.request({ method: 'MOVE', url: `${base}/.file`, headers: { ...common, Overwrite: 'F' }, signal })
    onProgress(1)
  } catch (e) {
    // Leave no half-assembled upload behind.
    axios.request({ method: 'DELETE', url: base }).catch(() => {})
    throw e
  }
}

// ---- trash bin (used to undo a delete)
const NS_NC = 'http://nextcloud.org/ns'
const TRASH_BODY = `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns">
  <d:prop><nc:trashbin-filename/><nc:trashbin-original-location/><nc:trashbin-deletion-time/></d:prop>
</d:propfind>`

function trashRoot(uid) {
  return generateRemoteUrl(`dav/trashbin/${encodeURIComponent(uid)}`)
}

/** Parse a trash PROPFIND into [{href, name, original, deletedAt}] (deletedAt in seconds). */
export function parseTrash(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const out = []
  for (const r of Array.from(doc.getElementsByTagNameNS(NS_D, 'response'))) {
    const original = text(r, NS_NC, 'trashbin-original-location')
    if (!original) continue // the trash folder itself
    out.push({
      href: (text(r, NS_D, 'href') || '').replace(/^https?:\/\/[^/]+/, ''),
      name: text(r, NS_NC, 'trashbin-filename') || '',
      original: original.replace(/^\/+/, ''),
      deletedAt: Number(text(r, NS_NC, 'trashbin-deletion-time')) || 0,
    })
  }
  return out
}

/** Newest trash item whose original location is `<mount>/<path>`, or null. Group folder trash is included. */
export async function findInTrash(uid, mount, path) {
  const r = await axios.request({
    method: 'PROPFIND',
    url: `${trashRoot(uid)}/trash`,
    headers: { Depth: '1', 'Content-Type': 'application/xml' },
    data: TRASH_BODY,
    responseType: 'text',
    transformResponse: (d) => d,
  })
  const want = joinPath(mount, path)
  const hits = parseTrash(r.data).filter((t) => t.original === want).sort((a, b) => b.deletedAt - a.deletedAt)
  return hits[0] || null
}

/** Restore a trash item to its original location (MOVE into trashbin/<uid>/restore/). */
export function restoreFromTrash(uid, item) {
  const leaf = item.href.replace(/\/$/, '').split('/').pop()
  return axios.request({
    method: 'MOVE',
    url: item.href, // server-relative href from the PROPFIND; same origin as the page
    headers: { Destination: `${trashRoot(uid)}/restore/${leaf}`, Overwrite: 'F' },
  })
}

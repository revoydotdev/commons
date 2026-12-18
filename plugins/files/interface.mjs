// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * files/v1: a group's shared folder space.
 *
 * A "space" is the folder a group of members shares (a Nextcloud groupfolder,
 * later an S3 prefix or plain WebDAV share). Paths inside a space are
 * absolute, '/'-separated, and never leave the space.
 *
 * A provider exposes a `files` service with these async methods:
 *
 *   capabilities()                              -> Capabilities
 *   listSpaces({ groups? })                     -> Space[]
 *   getSpace(spaceId)                           -> Space            (throws not_found)
 *   list(spaceId, path)                         -> Entry[]          (directories first, then by name)
 *   stat(spaceId, path)                         -> Entry
 *   read(spaceId, path)                         -> { entry, data: Uint8Array }
 *   write(spaceId, path, data, opts)            -> Entry            (create or overwrite)
 *   mkdir(spaceId, path)                        -> Entry            (conflict if it exists)
 *   move(spaceId, from, to, opts)               -> Entry
 *   delete(spaceId, path)                       -> void
 *   shareToGroup(spaceId, path, share)          -> Share            (needs capabilities().share)
 *   listShares(spaceId, path)                   -> Share[]          (needs capabilities().share)
 *   quota(spaceId)                              -> { usedBytes, totalBytes|null }
 *   exportSpace(spaceId)                        -> { spaceId, totalBytes, files: [{ path, size, etag }] }
 *   davUrl(spaceId)                             -> string           (for clients that mount the space)
 *
 * opts for write: { actor?: string, createParents?: boolean }.
 * opts for move:  { overwrite?: boolean }.
 * share:          { group: string, permission: 'read' | 'write' }.
 *
 * Semantics every provider must honour (see conformance.mjs):
 *  - Paths are normalised and validated by `normalizePath`; '..', empty
 *    segments, backslashes and control characters throw FilesError('validation').
 *  - write() does not create missing parent directories unless
 *    `createParents` is true; a missing parent is not_found.
 *  - move() onto an existing path is a conflict unless `overwrite` is true.
 *  - Bytes round-trip exactly.
 *
 * Optional behaviour is declared in `capabilities()`; the conformance suite
 * skips the matching tests with the provider's stated reason. A provider must
 * refuse (FilesError('unsupported')) what it cannot do and never fake it.
 */

export const INTERFACE_ID = 'files/v1';

export const CAPABILITY_KEYS = Object.freeze(['share', 'actorAttribution', 'createParents']);

export class FilesError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'FilesError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const bad = (m) => new FilesError('validation', m);

/** Canonical absolute path inside a space. '/' is the space root. */
export function normalizePath(path) {
  if (typeof path !== 'string' || path === '') throw bad('path must be a non-empty string');
  if (!path.startsWith('/')) throw bad('path must start with "/"');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) throw bad('path contains a control character or backslash');
  const parts = path.split('/').slice(1);
  if (parts.length === 1 && parts[0] === '') return '/';
  if (parts.at(-1) === '') parts.pop(); // one trailing slash is tolerated
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..') throw bad(`path segment "${p}" is not allowed`);
  }
  return `/${parts.join('/')}`;
}

export function parentOf(path) {
  const p = normalizePath(path);
  if (p === '/') return null;
  const i = p.lastIndexOf('/');
  return i === 0 ? '/' : p.slice(0, i);
}

export function toBytes(data) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw bad('data must be a string, Uint8Array or ArrayBuffer');
}

export const SHARE_PERMISSIONS = Object.freeze(['read', 'write']);

export function normalizeShare(share) {
  if (!share || typeof share !== 'object') throw bad('share must be an object');
  if (typeof share.group !== 'string' || !share.group.trim()) throw bad('share.group is required');
  if (!SHARE_PERMISSIONS.includes(share.permission)) throw bad('share.permission must be "read" or "write"');
  return { group: share.group.trim(), permission: share.permission };
}

export function sortEntries(entries) {
  return [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

export const FILES_METHODS = Object.freeze([
  'capabilities',
  'listSpaces',
  'getSpace',
  'list',
  'stat',
  'read',
  'write',
  'mkdir',
  'move',
  'delete',
  'shareToGroup',
  'listShares',
  'quota',
  'exportSpace',
  'davUrl',
]);

export function assertFilesService(service) {
  for (const m of FILES_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`files/v1 service is missing ${m}()`);
  }
  return service;
}

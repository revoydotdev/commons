// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Global ids: base64url("<prefix>:<localId>"). The prefix names the node type's
 * owner (e.g. "tables.row"); the local id is whatever the provider uses and may
 * itself contain ":". Ids are opaque to clients and carry no authority: every
 * lookup still goes through the owning module's access rule.
 */

const PREFIX = /^[a-z][a-z0-9.-]{0,63}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

export function encodeId(prefix, localId) {
  if (typeof prefix !== 'string' || !PREFIX.test(prefix)) throw new TypeError('invalid id prefix');
  if (localId === undefined || localId === null || String(localId) === '') throw new TypeError('empty local id');
  return Buffer.from(`${prefix}:${localId}`, 'utf8').toString('base64url');
}

/** @returns {{ prefix: string, localId: string } | null} null for anything malformed */
export function decodeId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > 1024 || !B64URL.test(id)) return null;
  const text = Buffer.from(id, 'base64url').toString('utf8');
  const at = text.indexOf(':');
  if (at <= 0 || at === text.length - 1) return null;
  const prefix = text.slice(0, at);
  if (!PREFIX.test(prefix)) return null;
  // Reject non-canonical encodings so one node has one id.
  if (Buffer.from(text, 'utf8').toString('base64url') !== id) return null;
  return { prefix, localId: text.slice(at + 1) };
}

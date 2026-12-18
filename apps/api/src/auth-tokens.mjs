// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Bearer-token helpers. Tokens are compared as SHA-256 digests with
 * timingSafeEqual so comparison time does not depend on where they differ.
 * Nothing here logs or returns a token.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value) => createHash('sha256').update(String(value)).digest();

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') return false;
  return timingSafeEqual(digest(a), digest(b));
}

export function bearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : null;
}

/**
 * Find the key whose token equals `presented`. Every entry is compared, with no
 * early exit, so timing does not reveal which node ids exist.
 * @param {Record<string,string>} tokensByKey
 * @returns {string|null}
 */
export function matchToken(tokensByKey, presented) {
  if (typeof presented !== 'string' || presented === '') return null;
  let found = null;
  for (const [key, token] of Object.entries(tokensByKey ?? {})) {
    if (safeEqual(presented, token) && found === null) found = key;
  }
  return found;
}

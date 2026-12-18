/**
 * Minimal zero-dependency HS256 JWT signer/verifier built on node:crypto.
 * @license AGPL-3.0-or-later
 * @copyright SL Revoy / Commons contributors
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_EXPIRES_IN_SEC = 15 * 60;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSecret(secret) {
  if (typeof secret === 'string') {
    if (secret.length === 0) throw new TypeError('JWT secret must be a non-empty string');
    return Buffer.from(secret, 'utf8');
  }
  if (Buffer.isBuffer(secret) && secret.length > 0) return secret;
  throw new TypeError('JWT secret must be a non-empty string or Buffer');
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeJson(part) {
  if (typeof part !== 'string' || !part || !BASE64URL_PATTERN.test(part)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sign(signingInput, key) {
  return createHmac('sha256', key).update(signingInput).digest();
}

function safeEqualBase64Url(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (!BASE64URL_PATTERN.test(left) || !BASE64URL_PATTERN.test(right)) return false;
  const a = Buffer.from(left, 'base64url');
  const b = Buffer.from(right, 'base64url');
  // Reject non-canonical trailing bits so a token cannot be mutated into an
  // alternative encoding that decodes to the same signature bytes.
  if (a.toString('base64url') !== left || b.toString('base64url') !== right) return false;
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Sign a claim set as an HS256 JWT.
 * @param {Record<string, unknown>} payload
 * @param {string | Buffer} secret
 * @param {{ expiresInSec?: number }} [options]
 * @returns {string}
 */
export function signJwt(payload, secret, options = {}) {
  if (!isPlainObject(payload)) throw new TypeError('signJwt payload must be an object');
  const key = normalizeSecret(secret);
  const opts = isPlainObject(options) ? options : {};
  const nowSec = Math.floor(Date.now() / 1000);

  let exp = payload.exp;
  if (opts.expiresInSec !== undefined) {
    if (typeof opts.expiresInSec !== 'number' || !Number.isFinite(opts.expiresInSec)) {
      throw new TypeError('expiresInSec must be a finite number');
    }
    exp = nowSec + Math.trunc(opts.expiresInSec);
  } else if (exp === undefined) {
    exp = nowSec + DEFAULT_EXPIRES_IN_SEC;
  }
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new TypeError('exp must be a finite number');
  }

  const claims = {
    ...payload,
    iat: typeof payload.iat === 'number' ? payload.iat : nowSec,
    exp,
  };
  const header = { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${encodeJson(header)}.${encodeJson(claims)}`;
  const signature = sign(signingInput, key).toString('base64url');
  return `${signingInput}.${signature}`;
}

/**
 * Verify an HS256 JWT's structure, signature, and `exp` claim.
 * Returns the decoded claims, or `null` when the token is missing, malformed,
 * tampered with, signed with another secret, or expired.
 * @param {string} token
 * @param {string | Buffer} secret
 * @returns {Record<string, unknown> | null}
 */
export function verifyJwt(token, secret) {
  let key;
  try {
    key = normalizeSecret(secret);
  } catch {
    return null;
  }
  if (typeof token !== 'string' || token.length === 0) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart || !signaturePart) return null;

  const header = decodeJson(headerPart);
  if (!header || header.alg !== 'HS256') return null;

  const expected = sign(`${headerPart}.${payloadPart}`, key).toString('base64url');
  if (!safeEqualBase64Url(expected, signaturePart)) return null;

  const payload = decodeJson(payloadPart);
  if (!payload) return null;

  if (payload.exp !== undefined) {
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    const nowSec = Date.now() / 1000;
    if (nowSec >= payload.exp) return null;
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return null;
    if (Date.now() / 1000 < payload.nbf) return null;
  }

  return payload;
}

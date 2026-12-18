/**
 * Commons Auth & 3-cookie forward-auth SSO module.
 * @license AGPL-3.0-or-later
 * @copyright SL Revoy / Commons contributors
 */

import { randomBytes, randomUUID } from 'node:crypto';

import { parsePrincipalFromGroups } from '../../packages/core/src/index.mjs';
import { signJwt, verifyJwt } from './jwt.mjs';
import { buildSessionCookies as buildCookies, logoutCookies as buildLogoutCookies } from './cookies.mjs';

const DEFAULT_ACCESS_TTL_SEC = 15 * 60;
const DEFAULT_REFRESH_TTL_SEC = 7 * 24 * 60 * 60;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function normalizeGroups(groups) {
  if (groups === null || groups === undefined) return [];
  let list;
  if (typeof groups === 'string') list = groups.split(',');
  else if (typeof groups[Symbol.iterator] === 'function') list = [...groups];
  else return [];
  const names = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      const value = entry.trim().replace(/^["']|["']$/g, '').trim();
      if (value) names.push(value);
    } else if (isPlainObject(entry)) {
      const name = entry.name ?? entry.displayName ?? entry.id;
      if (typeof name === 'string' && name.trim()) names.push(name.trim());
    }
  }
  return [...new Set(names)];
}

function normalizeProfile(raw, fallbackEmail, policyConfig) {
  const profile = isPlainObject(raw) ? raw : {};
  const email = firstNonEmptyString(profile.email, fallbackEmail).toLowerCase();
  const username = firstNonEmptyString(
    profile.username,
    profile.userName,
    email ? email.split('@')[0] : '',
    'member',
  );
  const displayName = firstNonEmptyString(profile.displayName, profile.name, username);
  const groups = normalizeGroups(profile.groups);
  const principal = parsePrincipalFromGroups(groups, policyConfig);
  return {
    ...profile,
    id: profile.id !== undefined && profile.id !== null ? String(profile.id) : `usr_${username}`,
    username,
    email,
    displayName,
    groups,
    role: profile.role ?? principal.role,
    silos: Array.isArray(profile.silos) ? [...profile.silos] : [...principal.silos],
    capabilities: Array.isArray(profile.capabilities)
      ? [...profile.capabilities]
      : [...principal.capabilities],
  };
}

function readHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  if (typeof headers.get === 'function') {
    const value = headers.get(name) ?? headers.get(target);
    return formatHeaderValue(value);
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return formatHeaderValue(value);
  }
  return '';
}

function formatHeaderValue(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean).join(',');
  return String(value).trim();
}

function parseGroupHeader(value) {
  if (!value) return [];
  return [...new Set(
    value
      .split(',')
      .map((group) => group.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean),
  )];
}

function normalizeSecret(secret) {
  if (typeof secret === 'string' && secret.length > 0) return secret;
  if (Buffer.isBuffer(secret) && secret.length > 0) return secret;
  throw new TypeError('createAuthModule requires a non-empty secret');
}

/**
 * Create the Commons auth module.
 * @param {{
 *   config?: Record<string, any>,
 *   identity: { authenticate: (email: string, password: string) => any },
 *   secret: string | Buffer,
 *   legacyUpgradeHook?: (email: string, password: string) => any
 * }} deps
 */
export function createAuthModule({ config = {}, identity, secret, legacyUpgradeHook } = {}) {
  const cfg = isPlainObject(config) ? config : {};
  const authCfg = isPlainObject(cfg.auth) ? cfg.auth : {};
  const orgCfg = isPlainObject(cfg.org) ? cfg.org : {};
  const cookieCfg = isPlainObject(cfg.cookies) ? cfg.cookies : {};
  const signingSecret = normalizeSecret(secret ?? cfg.secret);
  const policyConfig = cfg.policy ?? cfg.policyConfig ?? authCfg.policy;
  const now = typeof cfg.now === 'function' ? cfg.now : () => Date.now();

  if (!identity || typeof identity.authenticate !== 'function') {
    throw new TypeError('createAuthModule requires identity.authenticate');
  }
  if (legacyUpgradeHook !== undefined && typeof legacyUpgradeHook !== 'function') {
    throw new TypeError('legacyUpgradeHook must be a function when provided');
  }

  const slug = firstNonEmptyString(
    cfg.slug,
    orgCfg.slug,
    authCfg.slug,
    cookieCfg.slug,
    cfg.cookieSlug,
    'commons',
  );
  const domain = firstNonEmptyString(
    cfg.domain,
    orgCfg.domain,
    authCfg.domain,
    cookieCfg.domain,
    cfg.cookieDomain,
  );
  const secure = cfg.secure !== undefined
    ? cfg.secure !== false
    : authCfg.secure !== undefined
      ? authCfg.secure !== false
      : cookieCfg.secure !== undefined
        ? cookieCfg.secure !== false
        : true;
  const accessTtlSec = firstFiniteNumber(
    cfg.accessTtlSec,
    cfg.accessTokenTtlSec,
    cfg.accessTtl,
    cfg.accessExpiresIn,
    cfg.jwtExpiresIn,
    authCfg.accessTtlSec,
    authCfg.accessTtl,
    authCfg.accessExpiresIn,
    DEFAULT_ACCESS_TTL_SEC,
  );
  const refreshTtlSec = firstFiniteNumber(
    cfg.refreshTtlSec,
    cfg.refreshTokenTtlSec,
    cfg.refreshTtl,
    cfg.refreshExpiresIn,
    authCfg.refreshTtlSec,
    authCfg.refreshTtl,
    authCfg.refreshExpiresIn,
    DEFAULT_REFRESH_TTL_SEC,
  );

  const cookieOptions = { slug, domain, secure };
  /** @type {Map<string, { profile: any, expiresAt: number, issuedAt: number }>} */
  const refreshTokens = new Map();

  function tokenClaims(profile) {
    return {
      sub: profile.id,
      username: profile.username,
      email: profile.email,
      displayName: profile.displayName,
      groups: [...profile.groups],
      role: profile.role,
      silos: [...profile.silos],
      capabilities: [...profile.capabilities],
      typ: 'access',
      jti: randomUUID(),
    };
  }

  function issueSession(rawProfile) {
    const profile = normalizeProfile(rawProfile, rawProfile?.email, policyConfig);
    const accessToken = signJwt(tokenClaims(profile), signingSecret, { expiresInSec: accessTtlSec });
    const refreshToken = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(24).toString('base64url');
    const issuedAt = now();
    refreshTokens.set(refreshToken, {
      profile,
      issuedAt,
      expiresAt: issuedAt + refreshTtlSec * 1000,
    });
    const tokens = { accessToken, refreshToken, csrfToken };
    const cookies = buildCookies({ ...cookieOptions, ...tokens });
    return {
      ok: true,
      profile,
      user: profile,
      ...tokens,
      tokens,
      cookies,
      tokenType: 'Bearer',
      expiresInSec: accessTtlSec,
    };
  }

  async function login(email, pw) {
    if (typeof email !== 'string' || email.trim().length === 0) return null;
    if (typeof pw !== 'string' || pw.length === 0) return null;

    const direct = await identity.authenticate(email, pw);
    if (direct) return issueSession(direct);

    if (typeof legacyUpgradeHook !== 'function') return null;

    let upgraded;
    try {
      upgraded = await legacyUpgradeHook(email, pw);
    } catch {
      return null;
    }
    if (!upgraded) return null;

    let profile = null;
    if (isPlainObject(upgraded)) {
      const candidate = isPlainObject(upgraded.profile)
        ? upgraded.profile
        : isPlainObject(upgraded.user)
          ? upgraded.user
          : upgraded;
      const looksLikeProfile = candidate && (
        candidate.id !== undefined
        || candidate.username !== undefined
        || candidate.email !== undefined
        || candidate.groups !== undefined
      );
      if (looksLikeProfile) profile = candidate;
    }

    if (!profile) {
      const retried = await identity.authenticate(email, pw);
      if (retried) profile = retried;
    }
    if (!profile) {
      const fallbackEmail = email.trim().toLowerCase();
      const local = fallbackEmail.split('@')[0] || 'member';
      profile = {
        id: `usr_${local}`,
        username: local,
        email: fallbackEmail,
        displayName: local,
        groups: [],
      };
    }
    return issueSession(profile);
  }

  async function refresh(refreshToken) {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) return null;
    const record = refreshTokens.get(refreshToken);
    if (!record) return null;
    if (now() >= record.expiresAt) {
      refreshTokens.delete(refreshToken);
      return null;
    }
    // Rotate: the presented token is single-use and revoked immediately.
    refreshTokens.delete(refreshToken);
    return issueSession(record.profile);
  }

  function verifyForwardAuth(headers) {
    const username = readHeader(headers, 'Remote-User');
    const email = readHeader(headers, 'Remote-Email').toLowerCase();
    const groupsHeader = readHeader(headers, 'Remote-Groups');
    if (!username || !email) return null;
    const groups = parseGroupHeader(groupsHeader);
    const principal = parsePrincipalFromGroups(groups, policyConfig);
    return {
      uid: username,
      username,
      email,
      groups: [...principal.groups],
      principal,
      role: principal.role,
      isSuperAdmin: principal.isSuperAdmin,
      isAdmin: principal.isAdmin,
      isMember: principal.isMember,
      silos: [...principal.silos],
      capabilities: [...principal.capabilities],
      siloPrefix: principal.siloPrefix,
      capabilityPrefix: principal.capabilityPrefix,
      hiddenSilos: [...principal.hiddenSilos],
    };
  }

  function buildSessionCookies(tokens = {}) {
    if (!isPlainObject(tokens)) throw new TypeError('buildSessionCookies expects a token object');
    const source = isPlainObject(tokens.tokens) ? tokens.tokens : tokens;
    return buildCookies({ ...cookieOptions, ...source });
  }

  function logoutCookies(overrides = {}) {
    const opts = isPlainObject(overrides) ? overrides : {};
    if (typeof opts.refreshToken === 'string' && opts.refreshToken) {
      refreshTokens.delete(opts.refreshToken);
    }
    const merged = {
      ...cookieOptions,
      ...(typeof opts.slug === 'string' ? { slug: opts.slug } : {}),
      ...(typeof opts.domain === 'string' ? { domain: opts.domain } : {}),
      ...(typeof opts.secure === 'boolean' ? { secure: opts.secure } : {}),
    };
    return buildLogoutCookies(merged);
  }

  return {
    login,
    refresh,
    verifyForwardAuth,
    buildSessionCookies,
    logoutCookies,
    verifyAccessToken(token) {
      const claims = verifyJwt(token, signingSecret);
      if (!claims || claims.typ !== 'access') return null;
      return claims;
    },
  };
}

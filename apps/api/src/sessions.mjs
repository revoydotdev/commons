// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Request authentication for the API: who is calling, and by which credential.
 *
 * Credentials are tried in this order, and the first valid one wins:
 *   1. the <slug>.sid cookie (an access JWT issued by modules/auth at login)
 *   2. Authelia forward-auth headers (Remote-User, Remote-Email, Remote-Groups), only when the
 *      deployment enables trustedProxy AND the TCP peer address is in its list. Anywhere else
 *      those headers are ordinary client input and are ignored.
 *   3. Authorization: Bearer <access JWT>
 *   4. Authorization: Bearer <static token> from secrets.viewerTokens (username -> token)
 *
 * Nothing presented -> anonymous (state "anonymous"). Something presented but nothing valid ->
 * state "invalid", which callers answer with 401. A stale cookie never blocks a valid bearer.
 *
 * Cookie-authenticated, state-changing requests must also carry the double-submit token:
 * X-CSRF-Token equal to the <slug>.csrf cookie. Requests marked Sec-Fetch-Site: cross-site are
 * refused whatever the credential. Bearer requests need neither (no ambient credential).
 */
import { parsePrincipalFromGroups } from '../../../packages/core/src/index.mjs';
import { bearerToken, matchToken, safeEqual } from './auth-tokens.mjs';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function parseCookies(header) {
  const jar = new Map();
  if (typeof header !== 'string') return jar;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    let value = part.slice(i + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    if (name && !jar.has(name)) jar.set(name, value);
  }
  return jar;
}

function normalizeAddress(addr) {
  if (typeof addr !== 'string') return '';
  const a = addr.trim().toLowerCase();
  return a.startsWith('::ffff:') && a.includes('.') ? a.slice(7) : a;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

/** Entries are exact addresses ("127.0.0.1", "::1") or IPv4 CIDR ranges ("198.51.100.0/24"). */
export function createAddressMatcher(entries = []) {
  const exact = new Set();
  const ranges = [];
  for (const raw of entries) {
    const entry = String(raw).trim();
    if (!entry) continue;
    const slash = entry.indexOf('/');
    if (slash === -1) { exact.add(normalizeAddress(entry)); continue; }
    const base = ipv4ToInt(entry.slice(0, slash));
    const bits = Number(entry.slice(slash + 1));
    if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
      throw new Error(`invalid trusted proxy entry: ${entry}`);
    }
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    ranges.push({ net: (base & mask) >>> 0, mask });
  }
  return (address) => {
    const a = normalizeAddress(address);
    if (!a) return false;
    if (exact.has(a)) return true;
    const n = ipv4ToInt(a);
    return n !== null && ranges.some((r) => ((n & r.mask) >>> 0) === r.net);
  };
}

const viewerFromClaims = (claims) => ({
  id: String(claims.username ?? claims.sub),
  displayName: claims.displayName ?? claims.username ?? String(claims.sub),
  groups: Array.isArray(claims.groups) ? [...claims.groups] : [],
});

/**
 * @param {{
 *   auth?: { verifyAccessToken: Function, verifyForwardAuth: Function } | null,
 *   slug: string,
 *   policy?: object,
 *   identity?: { listMembers?: Function },
 *   viewerTokens?: Record<string,string>,
 *   adminToken?: string | null,
 *   trustedProxy?: { enabled?: boolean, addresses?: string[] },
 * }} deps
 */
export function createSessionResolver({
  auth = null, slug, policy, identity, viewerTokens = {}, adminToken = null, trustedProxy = {},
}) {
  const proxyEnabled = trustedProxy?.enabled === true;
  const isTrustedPeer = proxyEnabled ? createAddressMatcher(trustedProxy.addresses ?? []) : () => false;
  const sidName = `${slug}.sid`;
  const csrfName = `${slug}.csrf`;

  function csrfOk(req, cookies) {
    const header = req.headers?.['x-csrf-token'];
    const cookie = cookies.get(csrfName);
    return typeof header === 'string' && typeof cookie === 'string' && safeEqual(header, cookie);
  }

  /** @returns {Promise<{state:'anonymous'|'invalid'|'ok', via?:string, viewer?:object, session?:object, needsCsrf?:boolean}>} */
  async function authenticate(req) {
    const cookies = parseCookies(req.headers?.cookie);
    let presented = false;

    const sid = cookies.get(sidName);
    if (sid && auth) {
      presented = true;
      const claims = auth.verifyAccessToken(sid);
      if (claims) {
        return { state: 'ok', via: 'cookie', viewer: viewerFromClaims(claims), session: sessionFromClaims(claims), needsCsrf: true };
      }
    }

    if (proxyEnabled && auth && isTrustedPeer(req.socket?.remoteAddress)) {
      const fwd = auth.verifyForwardAuth(req.headers ?? {});
      if (fwd) {
        const name = req.headers['remote-name'];
        return {
          state: 'ok',
          via: 'forward-auth',
          viewer: { id: fwd.username, displayName: (typeof name === 'string' && name.trim()) || fwd.username, groups: fwd.groups },
          session: { ...fwd, id: fwd.username, displayName: (typeof name === 'string' && name.trim()) || fwd.username },
          needsCsrf: false,
        };
      }
    }

    const bearer = bearerToken(req);
    if (bearer !== null) {
      presented = true;
      const claims = auth ? auth.verifyAccessToken(bearer) : null;
      if (claims) return { state: 'ok', via: 'bearer-jwt', viewer: viewerFromClaims(claims), session: sessionFromClaims(claims) };
      const username = matchToken(viewerTokens, bearer);
      if (username !== null) {
        const members = typeof identity?.listMembers === 'function' ? await identity.listMembers() : [];
        const member = members.find((m) => m.username === username && m.active !== false);
        if (member) {
          const viewer = { id: member.username, displayName: member.displayName ?? member.username, groups: member.groups ?? [] };
          return { state: 'ok', via: 'bearer-static', viewer, session: { ...viewer, username: viewer.id, email: member.email } };
        }
      }
    } else if (typeof req.headers?.authorization === 'string') {
      presented = true;
    }
    return { state: presented ? 'invalid' : 'anonymous' };
  }

  function sessionFromClaims(claims) {
    const v = viewerFromClaims(claims);
    return {
      id: v.id, username: v.id, email: claims.email, displayName: v.displayName, groups: v.groups,
      role: claims.role, silos: claims.silos ?? [], capabilities: claims.capabilities ?? [],
    };
  }

  /**
   * Request-level CSRF rules for state-changing methods. Returns null when allowed, or a reason.
   * `mutation: false` (a GraphQL POST that holds no mutation) skips the double-submit token only.
   */
  function csrfProblem(req, result, { mutation = true } = {}) {
    const method = (req.method ?? 'GET').toUpperCase();
    if (SAFE_METHODS.has(method)) return null;
    if (req.headers?.['sec-fetch-site'] === 'cross-site' && result.via !== 'bearer-jwt' && result.via !== 'bearer-static') {
      return 'cross-site request refused';
    }
    if (mutation && result.needsCsrf && !csrfOk(req, parseCookies(req.headers?.cookie))) {
      return 'missing or mismatched X-CSRF-Token';
    }
    return null;
  }

  const isAdmin = (result, req) => {
    if (adminToken && req) {
      const bearer = bearerToken(req);
      if (bearer !== null && safeEqual(bearer, adminToken)) return true;
    }
    return result.state === 'ok' && parsePrincipalFromGroups(result.viewer?.groups ?? [], policy).isAdmin;
  };

  return { authenticate, csrfProblem, isAdmin, cookieNames: { sid: sidName, csrf: csrfName } };
}

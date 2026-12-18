/**
 * Three-cookie session serialization for Commons forward-auth SSO.
 *   <slug>.sid     HttpOnly access token cookie
 *   <slug>.refresh HttpOnly refresh token cookie
 *   <slug>.csrf    JS-readable CSRF token cookie
 * @license AGPL-3.0-or-later
 * @copyright SL Revoy / Commons contributors
 */

const SLUG_PATTERN = /^[A-Za-z0-9_-]+$/;
const DOMAIN_PATTERN = /^\.?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const EXPIRED_DATE = 'Thu, 01 Jan 1970 00:00:00 GMT';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function normalizeCommon(options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const slug = typeof opts.slug === 'string' ? opts.slug.trim() : '';
  if (!slug || !SLUG_PATTERN.test(slug)) {
    throw new TypeError('cookie slug must be a non-empty cookie-name-safe string');
  }
  const domain = typeof opts.domain === 'string' ? opts.domain.trim() : '';
  if (domain && !DOMAIN_PATTERN.test(domain)) {
    throw new TypeError('cookie domain is invalid');
  }
  const secure = opts.secure !== false;
  return { slug, domain, secure };
}

function serializeCookie(name, value, attributes) {
  const parts = [`${name}=${value}`, 'Path=/'];
  if (attributes.domain) parts.push(`Domain=${attributes.domain}`);
  if (attributes.httpOnly) parts.push('HttpOnly');
  if (attributes.secure) parts.push('Secure');
  parts.push(`SameSite=${attributes.sameSite || 'Lax'}`);
  if (typeof attributes.maxAgeSec === 'number' && Number.isFinite(attributes.maxAgeSec)) {
    parts.push(`Max-Age=${Math.max(0, Math.trunc(attributes.maxAgeSec))}`);
  }
  if (attributes.expires) parts.push(`Expires=${attributes.expires}`);
  return parts.join('; ');
}

function requireToken(value, label) {
  if (!isNonEmptyString(value)) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return encodeURIComponent(value);
}

/**
 * Build the three Set-Cookie header values for an authenticated session.
 * @param {{
 *   slug: string,
 *   domain?: string,
 *   secure?: boolean,
 *   accessToken: string,
 *   refreshToken: string,
 *   csrfToken: string,
 *   accessMaxAgeSec?: number,
 *   refreshMaxAgeSec?: number
 * }} options
 * @returns {string[]}
 */
export function buildSessionCookies(options = {}) {
  const { slug, domain, secure } = normalizeCommon(options);
  const access = requireToken(options.accessToken, 'accessToken');
  const refresh = requireToken(options.refreshToken, 'refreshToken');
  const csrf = requireToken(options.csrfToken, 'csrfToken');

  const common = { domain, secure, sameSite: 'Lax' };
  const sid = serializeCookie(`${slug}.sid`, access, {
    ...common,
    httpOnly: true,
    maxAgeSec: options.accessMaxAgeSec,
  });
  const refreshCookie = serializeCookie(`${slug}.refresh`, refresh, {
    ...common,
    httpOnly: true,
    maxAgeSec: options.refreshMaxAgeSec,
  });
  const csrfCookie = serializeCookie(`${slug}.csrf`, csrf, {
    ...common,
    httpOnly: false,
    maxAgeSec: options.refreshMaxAgeSec,
  });

  const cookies = [sid, refreshCookie, csrfCookie];
  // Non-enumerable aliases keep the array the primary shape while allowing
  // callers/tests to address individual cookie strings by role.
  Object.defineProperties(cookies, {
    sid: { value: sid, enumerable: false },
    refresh: { value: refreshCookie, enumerable: false },
    csrf: { value: csrfCookie, enumerable: false },
  });
  return cookies;
}

/**
 * Build the three Set-Cookie header values that clear an existing session.
 * @param {{ slug: string, domain?: string, secure?: boolean }} options
 * @returns {string[]}
 */
export function logoutCookies(options = {}) {
  const { slug, domain, secure } = normalizeCommon(options);
  const common = {
    domain,
    secure,
    sameSite: 'Lax',
    maxAgeSec: 0,
    expires: EXPIRED_DATE,
  };
  const sid = serializeCookie(`${slug}.sid`, '', { ...common, httpOnly: true });
  const refresh = serializeCookie(`${slug}.refresh`, '', { ...common, httpOnly: true });
  const csrf = serializeCookie(`${slug}.csrf`, '', { ...common, httpOnly: false });

  const cookies = [sid, refresh, csrf];
  Object.defineProperties(cookies, {
    sid: { value: sid, enumerable: false },
    refresh: { value: refresh, enumerable: false },
    csrf: { value: csrf, enumerable: false },
  });
  return cookies;
}

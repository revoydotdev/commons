/**
 * Commons inbound LMTP / Mailgun envelope parser.
 *
 * Normalizes inbound sender/recipient addresses, extracts reply-relay thread
 * tokens (`reply+<token>@<relayDomain>`), and sanitizes headers so untrusted
 * transport payloads cannot smuggle control characters into stored mail.
 *
 * @license AGPL-3.0-or-later
 */

const DEFAULT_RELAY_DOMAIN = 'example.org';
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_TOKEN_LENGTH = 256;
const MAX_SUBJECT_LENGTH = 998;
const MAX_HEADER_VALUE_LENGTH = 2048;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, '');
}

function stripControlCharacters(value, { keepTab = false } = {}) {
  let out = String(value ?? '');
  // Collapse folded/CRLF injection attempts into a single horizontal space.
  out = out.replace(/\r\n?|\n/g, ' ');
  out = out.replace(/\u0000/g, '');
  if (keepTab) {
    out = out.replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  } else {
    out = out.replace(/[\u0001-\u0008\u0009\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  }
  return out.trim();
}

function cleanSubject(value) {
  if (value === null || value === undefined) return '';
  const clean = stripControlCharacters(value).replace(/\s+/g, ' ').trim();
  return clean.length > MAX_SUBJECT_LENGTH ? clean.slice(0, MAX_SUBJECT_LENGTH) : clean;
}

function sanitizeHeaderName(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const name = String(value).trim().toLowerCase();
  if (!name || name.length > 128) return '';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return '';
  return name;
}

function sanitizeHeaderValue(value) {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string' ? value : String(value);
  const clean = stripControlCharacters(raw, { keepTab: true });
  return clean.length > MAX_HEADER_VALUE_LENGTH ? clean.slice(0, MAX_HEADER_VALUE_LENGTH) : clean;
}

function headerEntries(headers) {
  if (headers === null || headers === undefined) return [];
  if (Array.isArray(headers)) {
    const entries = [];
    for (const item of headers) {
      if (Array.isArray(item) && item.length >= 2) {
        entries.push([item[0], item[1]]);
      } else if (isPlainObject(item) && (item.name !== undefined || item.key !== undefined)) {
        entries.push([item.name ?? item.key, item.value ?? '']);
      }
    }
    return entries;
  }
  if (isPlainObject(headers)) {
    return Object.entries(headers);
  }
  return [];
}

function sanitizeHeaders(headers) {
  const result = {};
  for (const [rawName, rawValue] of headerEntries(headers)) {
    const name = sanitizeHeaderName(rawName);
    if (!name) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const value of values) {
      const clean = sanitizeHeaderValue(value);
      if (!clean && rawValue === undefined) continue;
      if (Object.prototype.hasOwnProperty.call(result, name)) {
        result[name] = `${result[name]}, ${clean}`;
      } else {
        result[name] = clean;
      }
    }
  }
  return result;
}

function parseAddressParts(value) {
  if (typeof value !== 'string') return null;
  let raw = value.trim();
  if (!raw) return null;
  raw = raw.replace(/^mailto:/i, '').trim();
  const angle = raw.match(/<\s*([^<>]+)\s*>/);
  if (angle) raw = angle[1].trim();
  raw = raw.replace(/^"(.*)"$/, '$1').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0 || at === raw.length - 1) return null;
  const local = raw.slice(0, at).trim();
  const domain = normalizeDomain(raw.slice(at + 1));
  if (!local || !domain || /[\s<>]/.test(local) || /[\s<>]/.test(domain)) return null;
  const address = `${local}@${domain}`.toLowerCase();
  if (!EMAIL_PATTERN.test(address)) return null;
  return { local, localLower: local.toLowerCase(), domain, address };
}

function splitAddressList(value) {
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(...splitAddressList(item));
    return out;
  }
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function isValidToken(token) {
  if (typeof token !== 'string') return false;
  const value = token.trim();
  if (!value || value.length > MAX_TOKEN_LENGTH) return false;
  if (/[\s@<>]/.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  return true;
}

/**
 * Extract a reply-relay thread token from a single address. When
 * `relayDomain` is supplied, only addresses on that domain are accepted.
 */
export function extractThreadToken(address, relayDomain) {
  const parts = parseAddressParts(address);
  if (!parts) return null;
  const expectedDomain = normalizeDomain(relayDomain);
  if (expectedDomain && parts.domain !== expectedDomain) return null;
  if (!parts.localLower.startsWith('reply+')) return null;
  const token = parts.local.slice('reply+'.length).trim();
  return isValidToken(token) ? token : null;
}

/**
 * Build the canonical reply-relay address for a thread token.
 */
export function buildReplyAddress(token, relayDomain = DEFAULT_RELAY_DOMAIN) {
  const raw = typeof token === 'string' ? token.trim() : token;
  if (!isValidToken(raw)) {
    throw new TypeError('reply token must be a non-empty string without whitespace or "@"');
  }
  const domain = normalizeDomain(relayDomain) || DEFAULT_RELAY_DOMAIN;
  return `reply+${raw}@${domain}`;
}

function normalizeRecipients(value) {
  const rawParts = splitAddressList(value);
  const addresses = [];
  for (const part of rawParts) {
    const parsed = parseAddressParts(part);
    if (parsed && !addresses.includes(parsed.address)) addresses.push(parsed.address);
  }
  return { rawParts, addresses };
}

function collectRawRecipientStrings(envelope, headers) {
  const raw = [];
  raw.push(...splitAddressList(envelope.to));
  raw.push(...splitAddressList(envelope.cc));
  raw.push(...splitAddressList(envelope.recipients));
  for (const key of [
    'to',
    'cc',
    'delivered-to',
    'x-original-to',
    'x-envelope-to',
    'envelope-to',
    'x-rcpt-to',
    'resent-to',
  ]) {
    if (headers[key]) raw.push(...splitAddressList(headers[key]));
  }
  return raw;
}

/**
 * Parse and sanitize an inbound LMTP / Mailgun envelope.
 *
 * @param {{
 *   from?: string,
 *   to?: string | string[],
 *   cc?: string | string[],
 *   subject?: string,
 *   text?: string,
 *   body?: string,
 *   headers?: Record<string, unknown> | Array<[string, unknown]>,
 *   relayDomain?: string
 * }} envelope
 * @param {{ relayDomain?: string }} [options]
 */
export function parseInboundEnvelope(envelope, options = {}) {
  if (!isPlainObject(envelope)) {
    throw new TypeError('inbound envelope must be an object');
  }
  const opts = isPlainObject(options) ? options : {};
  const filterDomain = normalizeDomain(
    opts.relayDomain ?? envelope.relayDomain ?? '',
  );

  const fromParts = parseAddressParts(
    Array.isArray(envelope.from) ? envelope.from[0] : envelope.from,
  );
  const { addresses: to, rawParts: rawToParts } = normalizeRecipients(envelope.to);
  const { addresses: cc } = normalizeRecipients(envelope.cc);
  const headers = sanitizeHeaders(envelope.headers);
  const rawRecipients = [
    ...rawToParts,
    ...collectRawRecipientStrings({ ...envelope, to: undefined, cc: undefined }, headers),
  ];

  const threadTokens = [];
  let tokenDomain = '';
  for (const raw of rawRecipients) {
    for (const part of splitAddressList(raw)) {
      const parts = parseAddressParts(part);
      if (!parts) continue;
      if (filterDomain && parts.domain !== filterDomain) continue;
      if (!parts.localLower.startsWith('reply+')) continue;
      const token = extractThreadToken(part, filterDomain);
      if (!token) continue;
      if (!threadTokens.includes(token)) {
        threadTokens.push(token);
        if (!tokenDomain) tokenDomain = parts.domain;
      }
    }
  }

  const subject = cleanSubject(envelope.subject);
  const textSource = envelope.text !== undefined ? envelope.text : envelope.body;
  const text = typeof textSource === 'string' ? textSource : textSource == null ? '' : String(textSource);

  return {
    from: fromParts ? fromParts.address : '',
    to,
    cc,
    subject,
    text,
    headers,
    threadTokens,
    threadToken: threadTokens[0] ?? null,
    tokens: [...threadTokens],
    token: threadTokens[0] ?? null,
    relayDomain: filterDomain || tokenDomain || null,
  };
}

export default parseInboundEnvelope;

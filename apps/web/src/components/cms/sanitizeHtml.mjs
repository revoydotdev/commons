// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Pure ESM, dependency-free HTML sanitizer for editorial CMS content.
 *
 * Strategy: tokenize the input, drop dangerous elements together with their
 * contents, strip every non-allowlisted tag (keeping its text), and rebuild
 * allowlisted tags with a strict attribute policy. Only safe editorial tags
 * survive, and only <a> may carry attributes (safe href + title).
 */

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'a',
  'ul',
  'ol',
  'li',
  'strong',
  'em',
  'blockquote',
  'code',
]);

// Elements removed together with everything inside them.
const DANGEROUS_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'style',
  'svg',
  'math',
  'noscript',
  'template',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'link',
  'meta',
  'base',
]);

// Void elements never have children, so an unclosed one must not swallow the rest.
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const ALLOWED_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  colon: ':',
  tab: '\t',
  newline: '\n',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  rpar: ')',
  period: '.',
  comma: ',',
  semi: ';',
};

function escapeText(value) {
  return String(value).replace(/</g, '&lt;');
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntitiesOnce(value) {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);?/g, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const digits = isHex ? body.slice(2) : body.slice(1);
      const code = parseInt(digits, isHex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

function decodeEntities(value) {
  // Two passes catch common double-encoding tricks without over-decoding text.
  let current = value;
  for (let i = 0; i < 2; i += 1) {
    const next = decodeEntitiesOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Returns a safe URL string, or null when the URL must be dropped.
 * Relative URLs and fragment/query references are allowed.
 */
export function sanitizeUrl(raw) {
  if (raw == null) return null;
  let decoded = decodeEntities(String(raw));
  // Strip control characters, zero-width characters, and whitespace that
  // browsers ignore when resolving a URL scheme.
  decoded = decoded
    .replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .trim();
  if (!decoded) return null;

  const lower = decoded.toLowerCase();
  const schemeMatch = lower.match(/^([a-z][a-z0-9+.-]*):/);
  if (schemeMatch) {
    return ALLOWED_URL_SCHEMES.has(schemeMatch[1]) ? decoded : null;
  }
  // Defense in depth for payloads that still smuggle a script scheme without
  // matching the strict scheme grammar.
  if (/(?:javascript|vbscript|data):/i.test(lower)) return null;
  return decoded;
}

function parseAttributes(source) {
  const attrs = [];
  let i = 0;

  while (i < source.length) {
    while (i < source.length && /[\s/]/.test(source[i])) i += 1;
    if (i >= source.length) break;

    const nameStart = i;
    while (i < source.length && !/[\s=/>]/.test(source[i])) i += 1;
    const name = source.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < source.length && /\s/.test(source[i])) i += 1;
    let value = '';
    if (source[i] === '=') {
      i += 1;
      while (i < source.length && /\s/.test(source[i])) i += 1;
      if (source[i] === '"' || source[i] === "'") {
        const quote = source[i];
        i += 1;
        const valueStart = i;
        while (i < source.length && source[i] !== quote) i += 1;
        value = source.slice(valueStart, i);
        if (source[i] === quote) i += 1;
      } else {
        const valueStart = i;
        while (i < source.length && !/[\s>]/.test(source[i])) i += 1;
        value = source.slice(valueStart, i);
      }
    }

    attrs.push({ name, value });
  }

  return attrs;
}

function tokenize(html) {
  const tokens = [];
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (i < html.length) tokens.push({ type: 'text', value: html.slice(i) });
      break;
    }
    if (lt > i) tokens.push({ type: 'text', value: html.slice(i, lt) });

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }

    let j = lt + 1;
    let closing = false;
    if (html[j] === '/') {
      closing = true;
      j += 1;
    }

    if (!/[a-zA-Z]/.test(html[j] || '')) {
      // A stray '<' is not markup; escape it so it can never start a tag.
      tokens.push({ type: 'text', value: '&lt;' });
      i = lt + 1;
      continue;
    }

    const nameStart = j;
    while (j < html.length && /[a-zA-Z0-9:-]/.test(html[j])) j += 1;
    const name = html.slice(nameStart, j).toLowerCase();

    let quote = null;
    let end = -1;
    for (let k = j; k < html.length; k += 1) {
      const ch = html[k];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        end = k;
        break;
      }
    }

    if (end === -1) {
      // Unterminated tag-like markup: drop the remainder rather than risk
      // emitting a partial tag or handler text.
      break;
    }

    const attrSource = html.slice(j, end);
    const isSelfClosing = /\/\s*$/.test(attrSource);

    if (closing) {
      tokens.push({ type: 'close', name });
    } else {
      tokens.push({
        type: 'open',
        name,
        attrs: parseAttributes(attrSource.replace(/\/\s*$/, '')),
        selfClosing: isSelfClosing,
      });
    }
    i = end + 1;
  }

  return tokens;
}

function buildAnchor(attrs) {
  let href = null;
  let title = null;
  for (const attr of attrs) {
    if (attr.name.startsWith('on')) continue; // defense in depth
    if (attr.name === 'href' && href === null) {
      href = sanitizeUrl(attr.value);
    } else if (attr.name === 'title') {
      title = decodeEntities(attr.value);
    }
  }

  let output = '<a';
  if (href) {
    output += ` href="${escapeAttr(href)}"`;
    output += ' rel="noopener noreferrer"';
  }
  if (title) {
    output += ` title="${escapeAttr(title)}"`;
  }
  output += '>';
  return output;
}

/**
 * Sanitize an HTML string for CMS storage and preview rendering.
 *
 * @param {string} html
 * @returns {string}
 */
export function sanitizeHtml(html) {
  if (typeof html !== 'string' || html.length === 0) return '';

  const tokens = tokenize(html);
  const output = [];
  let skip = null; // { name, depth } for dangerous elements with children

  for (const token of tokens) {
    if (skip) {
      if (token.type === 'open' && token.name === skip.name && !token.selfClosing) {
        skip.depth += 1;
      } else if (token.type === 'close' && token.name === skip.name) {
        skip.depth -= 1;
        if (skip.depth <= 0) skip = null;
      }
      continue;
    }

    if (token.type === 'text') {
      output.push(escapeText(token.value));
      continue;
    }

    if (token.type === 'close') {
      if (ALLOWED_TAGS.has(token.name)) output.push(`</${token.name}>`);
      continue;
    }

    if (DANGEROUS_TAGS.has(token.name)) {
      if (!token.selfClosing && !VOID_TAGS.has(token.name)) {
        skip = { name: token.name, depth: 1 };
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(token.name)) {
      // Unknown tags are stripped; their text content is kept.
      continue;
    }

    if (token.name === 'a') {
      output.push(buildAnchor(token.attrs));
    } else {
      // Every other allowlisted tag is emitted without attributes.
      output.push(`<${token.name}>`);
    }
  }

  return output.join('');
}

export default sanitizeHtml;

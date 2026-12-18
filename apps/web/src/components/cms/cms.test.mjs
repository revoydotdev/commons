// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { sanitizeHtml, sanitizeUrl } from './sanitizeHtml.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const readSource = (name) => readFile(here(name), 'utf8');

const EDITORJSX = 'RichTextEditor.jsx';
const DRAWERJSX = 'RevisionDrawer.jsx';
const SANITIZER = 'sanitizeHtml.mjs';

const SAFE_TAGS = [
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
];

test('sanitizeHtml returns empty string for non-string or empty input', () => {
  assert.equal(sanitizeHtml(null), '');
  assert.equal(sanitizeHtml(undefined), '');
  assert.equal(sanitizeHtml(42), '');
  assert.equal(sanitizeHtml({}), '');
  assert.equal(sanitizeHtml(''), '');
});

test('sanitizeHtml preserves every safe editorial tag', () => {
  const input =
    '<h1>Title</h1><h2>Sub</h2><h3>Three</h3><h4>Four</h4>' +
    '<p>Body <strong>bold</strong> and <em>italic</em> and <code>code()</code></p>' +
    '<ul><li>one</li></ul><ol><li>two</li></ol>' +
    '<blockquote>Quoted text</blockquote>' +
    '<a href="https://example.org/docs">Docs</a>';
  const output = sanitizeHtml(input);

  for (const tag of SAFE_TAGS) {
    assert.match(output, new RegExp(`<${tag}(?:\\s[^>]*)?>`), `missing <${tag}>`);
  }
  assert.match(output, /<h1>Title<\/h1>/);
  assert.match(output, /<strong>bold<\/strong>/);
  assert.match(output, /<em>italic<\/em>/);
  assert.match(output, /<code>code\(\)<\/code>/);
  assert.match(output, /<blockquote>Quoted text<\/blockquote>/);
  assert.match(output, /<a href="https:\/\/example\.org\/docs" rel="noopener noreferrer">Docs<\/a>/);
});

test('sanitizeHtml strips script elements and their contents', () => {
  assert.equal(
    sanitizeHtml("<p>Before</p><script>alert('xss')</script><p>After</p>"),
    '<p>Before</p><p>After</p>',
  );
  assert.equal(
    sanitizeHtml('<script src="https://example.org/evil.js"></script><p>Safe</p>'),
    '<p>Safe</p>',
  );
  // Case-insensitive, nested, and unclosed variants.
  assert.equal(sanitizeHtml('<ScRiPt>alert(1)</sCrIpT><p>ok</p>'), '<p>ok</p>');
  assert.equal(
    sanitizeHtml('<script>one<script>two</script>three</script><p>tail</p>'),
    '<p>tail</p>',
  );
  const unclosed = sanitizeHtml('<p>ok</p><script>alert(1)');
  assert.equal(unclosed, '<p>ok</p>');
  assert.doesNotMatch(unclosed, /script|alert/i);
  // Self-closing script tags must not swallow following content.
  assert.equal(sanitizeHtml('<script src="x"/><p>kept</p>'), '<p>kept</p>');
});

test('sanitizeHtml removes iframe and object elements with contents', () => {
  const payloads = [
    '<iframe src="https://example.org/frame"></iframe><p>After</p>',
    '<iframe src="https://example.org/frame" />',
    '<object data="https://example.org/x.swf"><p>fallback</p></object><p>After</p>',
    '<IFRAME SRC="x">bad</IFRAME>tail',
    '<object data="x"/><ul><li>item</li></ul>',
  ];
  for (const payload of payloads) {
    const output = sanitizeHtml(payload);
    assert.doesNotMatch(output, /<(?:iframe|object)\b/i, `kept dangerous tag for ${payload}`);
    assert.doesNotMatch(output, /<\/?(?:script|iframe|object)/i);
  }
  assert.equal(
    sanitizeHtml('<iframe src="x"></iframe><p>After</p>'),
    '<p>After</p>',
  );
  assert.equal(
    sanitizeHtml('<object data="x"><p>fallback</p></object><p>After</p>'),
    '<p>After</p>',
  );
});

test('sanitizeHtml strips on* event handlers on allowed and disallowed tags', () => {
  assert.equal(
    sanitizeHtml('<p onclick="alert(1)" onmouseover=alert(2)>Text</p>'),
    '<p>Text</p>',
  );
  const link = sanitizeHtml(
    '<a href="https://example.org" onclick="alert(1)" ONERROR="alert(2)" onMouseOver = "x">Go</a>',
  );
  assert.match(link, /<a href="https:\/\/example\.org"[^>]*>Go<\/a>/);
  assert.doesNotMatch(link, /\bon[a-z]+\s*=/i);

  const img = sanitizeHtml('<img src="x" onerror="alert(1)">');
  assert.doesNotMatch(img, /<img|onerror/i);

  for (const tag of ['h1', 'h2', 'p', 'strong', 'em', 'blockquote', 'code', 'li']) {
    const output = sanitizeHtml(`<${tag} onload="alert(1)" onfocus="alert(2)">x</${tag}>`);
    assert.doesNotMatch(output, /\bon[a-z]+\s*=/i, `handler survived on ${tag}`);
  }
});

test('sanitizeHtml rejects javascript: URLs in every common obfuscation', () => {
  const payloads = [
    '<a href="javascript:alert(1)">click</a>',
    '<a href="JaVaScRiPt:alert(1)">click</a>',
    '<a href="   javascript:alert(1)">click</a>',
    '<a href="java\tscript:alert(1)">click</a>',
    '<a href="java\nscript:alert(1)">click</a>',
    '<a href="&#106;avascript:alert(1)">click</a>',
    '<a href="&#x6A;avascript:alert(1)">click</a>',
    '<a href="&#106&#97&#118&#97&#115&#99&#114&#105&#112&#116&#58;alert(1)">click</a>',
    '<a href="javascript&colon;alert(1)">click</a>',
    '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;:alert(1)">click</a>',
    '<a href="javascript:alert(1)" onclick="alert(2)">click</a>',
    '<a href=javascript:alert(1)>click</a>',
  ];
  for (const payload of payloads) {
    const output = sanitizeHtml(payload);
    assert.doesNotMatch(output, /javascript/i, `javascript survived: ${payload}`);
    assert.doesNotMatch(output, /href\s*=/i, `unsafe href survived: ${payload}`);
    assert.doesNotMatch(output, /\bon[a-z]+\s*=/i);
    assert.match(output, /<a>click<\/a>/);
  }
});

test('sanitizeHtml rejects other dangerous schemes but keeps safe links', () => {
  for (const scheme of ['vbscript:msgbox(1)', 'data:text/html,<script>x</script>', 'file:///etc/hosts']) {
    const output = sanitizeHtml(`<a href="${scheme}">x</a>`);
    assert.doesNotMatch(output, /href=/i, `scheme survived: ${scheme}`);
  }

  const safe = [
    'https://example.org/page?a=1&b=2',
    'http://example.org',
    'mailto:editor@example.org',
    'tel:+15550100',
    '/relative/path',
    './local',
    '../up',
    '#section',
    '?query=1',
  ];
  for (const href of safe) {
    const output = sanitizeHtml(`<a href="${href.replace(/&/g, '&amp;')}">x</a>`);
    assert.match(output, /href="/, `safe href dropped: ${href}`);
  }
  assert.equal(sanitizeUrl('https://example.org/a?x=1&y=2'), 'https://example.org/a?x=1&y=2');
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl(''), null);
});

test('sanitizeHtml strips unknown tags while preserving text and safe markup', () => {
  assert.equal(sanitizeHtml('<div><span>Hello</span> <strong>world</strong></div>'), 'Hello <strong>world</strong>');
  assert.equal(sanitizeHtml('<section><p>Para</p></section>'), '<p>Para</p>');
  assert.equal(sanitizeHtml('<svg onload="alert(1)"><text>bad</text></svg><p>ok</p>'), '<p>ok</p>');
  assert.equal(sanitizeHtml('<style>body{display:none}</style><p>ok</p>'), '<p>ok</p>');
  assert.equal(sanitizeHtml('<!-- comment --><p>ok</p>'), '<p>ok</p>');
});

test('sanitizeHtml escapes stray angle brackets and handles malformed tags', () => {
  assert.equal(sanitizeHtml('5 < 6 and 7 > 3'), '5 &lt; 6 and 7 > 3');
  const malformed = sanitizeHtml('<script');
  assert.equal(malformed, '');
  assert.doesNotMatch(malformed, /<script/i);
  const unterminatedImg = sanitizeHtml('<img src=x onerror=alert(1)');
  assert.doesNotMatch(unterminatedImg, /<img|onerror/i);
  // Mixed-character failed-tag attempts cannot reconstitute a tag.
  const nested = sanitizeHtml('<scr<script>ipt>alert(1)</script>');
  assert.doesNotMatch(nested, /<script/i);
  assert.doesNotMatch(nested, /<[a-z]/i);
});

test('sanitizeHtml neutralizes a mixed XSS corpus with no dangerous remnants', () => {
  const corpus = [
    '<script>alert(1)</script>',
    '<SCRIPT SRC=//evil.example.org/x.js></SCRIPT>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<object data="javascript:alert(1)"></object>',
    '<img src=x onerror=alert(1)>',
    '<p onmouseover="alert(1)">hover</p>',
    '<a href="javascript:alert(1)">x</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>',
    '<blockquote><script>alert(1)</script>safe</blockquote>',
    '<code onload=alert(1)>x</code>',
  ];
  for (const payload of corpus) {
    const output = sanitizeHtml(payload);
    assert.doesNotMatch(output, /<script/i);
    assert.doesNotMatch(output, /<iframe/i);
    assert.doesNotMatch(output, /<object/i);
    assert.doesNotMatch(output, /\bon[a-z]+\s*=/i);
    assert.doesNotMatch(output, /javascript:/i);
    assert.doesNotMatch(output, /data:text\/html/i);
  }
  assert.equal(
    sanitizeHtml('<blockquote><script>alert(1)</script>safe</blockquote>'),
    '<blockquote>safe</blockquote>',
  );
});

test('sanitizeHtml source is pure ESM with no external dependencies', async () => {
  const source = await readSource(SANITIZER);
  assert.match(source, /export\s+function\s+sanitizeHtml\s*\(/);
  assert.doesNotMatch(source, /^\s*import\s/m, 'sanitizer must not import external modules');
  assert.doesNotMatch(source, /^\s*require\s*\(/m);
  assert.match(source, /SPDX-License-Identifier:\s*AGPL-3\.0-or-later/);
});

test('RichTextEditor.jsx wires toolbar, sanitized preview, draft and publish controls', async () => {
  const source = await readSource(EDITORJSX);
  assert.match(source, /SPDX-License-Identifier:\s*AGPL-3\.0-or-later/);
  assert.match(source, /import\s*\{[^}]*sanitizeHtml[^}]*\}\s*from\s*'\.\/sanitizeHtml\.mjs'/);
  assert.match(source, /\/api\/cms\/blocks\//);
  assert.match(source, /blockUrl\(blockKey, 'draft'\)/);
  assert.match(source, /blockUrl\(blockKey, 'publish'\)/);
  assert.match(source, /method:\s*'PUT'/);
  assert.match(source, /method:\s*'POST'/);
  assert.match(source, /Save Draft/);
  assert.match(source, /Publish/);
  assert.match(source, /Sanitized preview/);
  assert.match(source, /dangerouslySetInnerHTML=\{\{\s*__html:\s*previewHtml/);
  assert.match(source, /sanitizeHtml\(/);
  assert.match(source, /role="toolbar"/);
  assert.match(source, /editor\.chain\(\)/);
  for (const command of ['toggleBold', 'toggleItalic', 'toggleBulletList', 'toggleOrderedList', 'toggleBlockquote']) {
    assert.match(source, new RegExp(command), `missing TipTap command ${command}`);
  }
});

test('RevisionDrawer.jsx wires revision list, diff preview, and restore-to-draft', async () => {
  const source = await readSource(DRAWERJSX);
  assert.match(source, /SPDX-License-Identifier:\s*AGPL-3\.0-or-later/);
  assert.match(source, /import\s*\{[^}]*sanitizeHtml[^}]*\}\s*from\s*'\.\/sanitizeHtml\.mjs'/);
  assert.match(source, /\/api\/cms\/blocks\//);
  assert.match(source, /\/draft/);
  assert.match(source, /method:\s*'PUT'/);
  assert.match(source, /Restore to draft/);
  assert.match(source, /Diff preview/);
  assert.match(source, /export\s+function\s+diffHtml/);
  assert.match(source, /diff\.map/);
  assert.match(source, /dangerouslySetInnerHTML=\{\{\s*__html:\s*selectedHtml/);
  assert.match(source, /sanitizeHtml\(revision\.html/);
  assert.match(source, /role="dialog"/);
});

test('CMS editor and drawer use --ph-* design tokens instead of raw colors', async () => {
  for (const file of [EDITORJSX, DRAWERJSX]) {
    const source = await readSource(file);
    const tokens = new Set(source.match(/var\(--ph-[a-z0-9-]+\)/g) || []);
    assert.ok(tokens.size >= 8, `${file} should reference a rich set of --ph-* tokens`);
    assert.match(source, /var\(--ph-ink\)/);
    assert.match(source, /var\(--ph-surface/);
    assert.match(source, /var\(--ph-border/);
    assert.match(source, /var\(--ph-accent/);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, `${file} contains raw hex colors`);
    assert.doesNotMatch(source, /rgba?\(/, `${file} contains raw rgb colors`);
  }
});

// Built from fragments so this test never contains a prohibited token verbatim.
const FORBIDDEN_TOKENS = [
  ['la', 'bor', 'tech', 'research', 'network'].join(''),
  ['la', 'bor', 'tech'].join(''),
  ['l', 't', 'r', 'n'].join(''),
  ['he', 'ph', 'aes', 'tus'].join(''),
  ['l', 't', '-', 'ad', 'min', 's'].join(''),
  ['l', 't', '-', 'mem', 'ber', 's'].join(''),
  ['wf6', 'f7v7', 'v'].join(''),
  ['pfyi', '7ngz', 'd5dw', 'npl'].join(''),
  ['no', 'co', 'db', '-pat', 'ch-ee'].join(''),
  ['se', 'da', '-de', 'sign'].join(''),
  ['se', 'da', '-lo', 'go'].join(''),
];

const PRIVATE_IP_PATTERN = new RegExp(
  `(?:${['192', '168'].join('\\.')}\\.|${['100', '64'].join('\\.')}\\.)\\d{1,3}`,
);
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ALLOWED_EMAIL_SUFFIXES = ['example.org', 'example.com'];

test('CMS source files contain zero proprietary strings, private IPs, or real emails', async () => {
  const files = [SANITIZER, EDITORJSX, DRAWERJSX, 'cms.test.mjs'];
  for (const file of files) {
    const source = await readSource(file);
    const lower = source.toLowerCase();
    for (const token of FORBIDDEN_TOKENS) {
      assert.ok(!lower.includes(token.toLowerCase()), `${file} contains a prohibited token`);
    }
    assert.doesNotMatch(source, PRIVATE_IP_PATTERN, `${file} contains a private IP`);
    const emails = source.match(EMAIL_PATTERN) || [];
    for (const email of emails) {
      assert.ok(
        ALLOWED_EMAIL_SUFFIXES.some((suffix) => email.toLowerCase().endsWith(`@${suffix}`)),
        `${file} contains a non-example email`,
      );
    }
  }
});

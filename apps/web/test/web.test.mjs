import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '..');

const REQUIRED_FILES = [
  'package.json',
  'index.html',
  'vite.config.js',
  'src/styles/tokens.css',
  'src/styles/app.css',
  'src/components/EditableRegion.jsx',
  'src/pages/PortalHome.jsx',
  'src/pages/MemberDirectory.jsx',
  'src/pages/OpsConsole.jsx',
  'src/App.jsx',
  'src/main.jsx',
];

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

async function walkFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const allFiles = await walkFiles(webRoot);

async function readSource(relativePath) {
  return readFile(path.join(webRoot, relativePath), 'utf8');
}

test('all expected portal files exist', async () => {
  for (const relativePath of REQUIRED_FILES) {
    await access(path.join(webRoot, relativePath));
  }
});

test('package.json declares @commons/web with React 18, Vite, and required scripts', async () => {
  const pkg = JSON.parse(await readSource('package.json'));
  assert.equal(pkg.name, '@commons/web');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'AGPL-3.0-or-later');
  assert.equal(pkg.private, true);
  for (const script of ['dev', 'build', 'preview']) {
    assert.ok(pkg.scripts?.[script], `missing ${script} script`);
  }
  assert.match(String(pkg.dependencies?.react ?? ''), /^[\^~]?18\./);
  assert.match(String(pkg.dependencies?.['react-dom'] ?? ''), /^[\^~]?18\./);
  assert.ok(pkg.devDependencies?.vite, 'vite should be a dev dependency');
  assert.ok(pkg.devDependencies?.['@vitejs/plugin-react'], 'React Vite plugin should be present');
});

test('vite config proxies /api to the local portal API', async () => {
  const viteConfig = await readSource('vite.config.js');
  assert.match(viteConfig, /['"]\/api['"]/);
  assert.match(viteConfig, /http:\/\/127\.0\.0\.1:5000/);
  assert.match(viteConfig, /@vitejs\/plugin-react/);
});

test('tokens.css defines neutral --ph-* surface, ink, accent, and badge tokens', async () => {
  const css = await readSource('src/styles/tokens.css');
  for (const token of ['--ph-surface', '--ph-ink', '--ph-accent']) {
    assert.match(css, new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), `${token} token missing`);
  }
  for (const tone of ['ok', 'degraded', 'down', 'unknown']) {
    for (const part of ['bg', 'ink', 'border']) {
      assert.match(
        css,
        new RegExp(`--ph-badge-${tone}-${part}\\s*:`),
        `--ph-badge-${tone}-${part} declaration missing`,
      );
    }
  }
});

test('unknown badge tokens are distinct from other tones and never green', async () => {
  const css = await readSource('src/styles/tokens.css');
  const declarations = new Map();
  for (const line of css.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(--ph-badge-(?:ok|degraded|down|unknown)-(?:bg|ink|border))\s*:\s*([^;]+);/,
    );
    if (match) declarations.set(match[1], match[2].trim());
  }

  for (const part of ['bg', 'ink', 'border']) {
    const unknownKey = `--ph-badge-unknown-${part}`;
    const unknownValue = declarations.get(unknownKey);
    assert.ok(unknownValue, `${unknownKey} must be defined`);
    for (const other of ['ok', 'degraded', 'down']) {
      assert.notEqual(
        unknownValue,
        declarations.get(`--ph-badge-${other}-${part}`),
        `${unknownKey} must be visually distinct from ${other}`,
      );
    }
    assert.doesNotMatch(unknownValue, /\bgreen\b/i, `${unknownKey} must not be green`);
    const hex = unknownValue.match(/#([0-9a-f]{6})/i);
    assert.ok(hex, `${unknownKey} should use a neutral hex color`);
    const red = parseInt(hex[1].slice(0, 2), 16);
    const green = parseInt(hex[1].slice(2, 4), 16);
    const blue = parseInt(hex[1].slice(4, 6), 16);
    assert.ok(!(green > red && green > blue), `${unknownKey} must not be a green tone`);
  }
});

test('every JSX and CSS source file uses --ph-* design tokens', async () => {
  const sourceFiles = allFiles.filter((file) => /\.(jsx|css)$/i.test(file));
  assert.ok(sourceFiles.length >= 7, 'expected JSX and CSS source files');
  for (const file of sourceFiles) {
    const relative = path.relative(webRoot, file);
    if (relative === 'src/main.jsx') continue;
    const text = await readFile(file, 'utf8');
    assert.match(text, /--ph-[a-z0-9-]+/i, `${relative} should reference --ph-* tokens`);
  }
});

test('pages and editor wire the expected API endpoints', async () => {
  const editable = await readSource('src/components/EditableRegion.jsx');
  assert.match(editable, /\/api\/cms\/blocks\//);
  assert.match(editable, /\/draft/);
  assert.match(editable, /\/publish/);
  assert.match(editable, /method:\s*'PUT'/);
  assert.match(editable, /method:\s*'POST'/);

  const portal = await readSource('src/pages/PortalHome.jsx');
  assert.match(portal, /\/api\/config\/public/);
  assert.match(portal, /blockKey="hero"/);
  assert.match(portal, /blockKey="about"/);

  const directory = await readSource('src/pages/MemberDirectory.jsx');
  assert.match(directory, /\/api\/members/);

  const ops = await readSource('src/pages/OpsConsole.jsx');
  assert.match(ops, /\/api\/healthz/);
  assert.match(ops, /\/api\/ops\/summary/);
  assert.match(ops, /\/api\/ops\/reconcile/);
  assert.match(ops, /Reconcile Drift/);

  const app = await readSource('src/App.jsx');
  assert.match(app, /Portal/);
  assert.match(app, /Directory/);
  assert.match(app, /Ops Console/);
});

test('portal sources contain zero prohibited strings, IPs, or non-placeholder emails', async () => {
  for (const file of allFiles) {
    const relative = path.relative(webRoot, file);
    const text = await readFile(file, 'utf8');
    const lowerName = relative.toLowerCase();
    const lowerText = text.toLowerCase();

    for (const token of FORBIDDEN_TOKENS) {
      assert.ok(!lowerName.includes(token), `${relative} filename contains a prohibited token`);
      assert.ok(!lowerText.includes(token), `${relative} contains a prohibited token`);
    }

    assert.equal(
      text.match(PRIVATE_IP_PATTERN),
      null,
      `${relative} contains a private-range address`,
    );

    for (const email of text.match(EMAIL_PATTERN) ?? []) {
      const lowerEmail = email.toLowerCase();
      assert.ok(
        ALLOWED_EMAIL_SUFFIXES.some((suffix) => lowerEmail.endsWith(`@${suffix}`)),
        `${relative} contains a non-placeholder email address: ${email}`,
      );
    }
  }
});

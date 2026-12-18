/**
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFile(path.join(root, p), 'utf8');

test('Sovereignty page is wired into the app nav and fetches the report', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /import Sovereignty from '\.\/pages\/Sovereignty\.jsx'/);
  assert.match(app, /id: 'sovereignty'/);
  assert.match(app, /<Sovereignty \/>/);
  const page = await read('src/pages/Sovereignty.jsx');
  assert.match(page, /fetch\('\/api\/sovereignty'/);
});

test('unknown is its own owner bucket and no-data renders as unknown, not zero', async () => {
  const page = await read('src/pages/Sovereignty.jsx');
  assert.match(page, /key: 'unknown'/);
  assert.match(page, /'no data'/);
  assert.match(page, /unknown, not zero/);
  const css = await read('src/styles/app.css');
  assert.match(css, /\.ph-share-seg--unknown\s*\{[^}]*repeating-linear-gradient/);
  assert.match(css, /--ph-badge-unknown-border/);
});

test('dependency list shows exit path and flags a missing one', async () => {
  const page = await read('src/pages/Sovereignty.jsx');
  assert.match(page, /Exit path:/);
  assert.match(page, /none declared/);
  assert.match(page, /no exit path/);
});

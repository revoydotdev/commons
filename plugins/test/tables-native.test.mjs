// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createTablesPlugin } from '../tables/plugin.mjs';
import { createMemoryQuery, SQL } from '../tables/store.mjs';
import { runTablesConformance } from '../tables/conformance.mjs';

const fresh = () => createTablesPlugin({ query: createMemoryQuery() });

test('tables-native passes the tables/v1 conformance suite', async (t) => {
  await runTablesConformance(t, async () => fresh().tables);
});

test('tables-native declares a truthful v2 contract', async () => {
  const p = fresh();
  assert.equal(p.id, 'tables-native');
  assert.equal(p.contractVersion, 2);
  assert.deepEqual(p.provides, [{ interface: 'tables/v1', kind: 'bespoke' }]);
  assert.equal(p.sovereignty.runsOn, 'self-hosted');
  assert.equal(p.sovereignty.upstream, null);
  assert.deepEqual(p.sovereignty.externalServices, []);
  assert.match(p.sovereignty.exitPath, /pg_dump/);
  assert.match(p.sovereignty.exitPath, /CSV/);
  assert.equal((await p.health()).status, 'ok');
});

test('tables-native health is down when the database is unreachable', async () => {
  const p = createTablesPlugin({
    query: async () => {
      throw new Error('connection refused');
    },
  });
  const h = await p.health();
  assert.equal(h.status, 'down');
});

test('tables-native requires an injected query function', () => {
  assert.throws(() => createTablesPlugin({}), TypeError);
});

test('every statement the store defines is covered by the migration schema', async () => {
  const sql = await readFile(new URL('../tables/migrations/001_commons_tables.sql', import.meta.url), 'utf8');
  for (const table of ['tables', 'fields', 'records', 'audit']) {
    assert.match(sql, new RegExp(`commons_tables\\.${table}\\b`));
  }
  const used = new Set();
  for (const stmt of Object.values(SQL)) {
    for (const m of stmt.matchAll(/commons_tables\.(\w+)/g)) used.add(m[1]);
  }
  for (const name of used) assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS commons_tables\\.${name}\\b`));
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS commons_tables/);
});

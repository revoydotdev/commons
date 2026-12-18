// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNocodbTables, UNSUPPORTED } from '../nocodb/tables-adapter.mjs';
import { startFakeNocodb } from '../nocodb/fake-nocodb.mjs';
import { runTablesConformance } from '../tables/conformance.mjs';
import { TablesError } from '../tables/interface.mjs';

test('nocodb adapter passes the tables/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runTablesConformance(t, async () => {
      const fake = await startFakeNocodb();
      servers.push(fake);
      return createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('nocodb adapter declares what it cannot do, and refuses rather than fakes it', async () => {
  const fake = await startFakeNocodb();
  try {
    const s = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    const caps = await s.capabilities();
    assert.deepEqual(
      [caps.audit, caps.optimisticConcurrency, caps.linkToRow, caps.callerIds],
      [false, false, false, false],
    );
    for (const k of ['audit', 'optimisticConcurrency', 'linkToRow', 'callerIds']) assert.equal(caps.unsupported[k], UNSUPPORTED[k]);
    const tb = await s.createTable({ name: 'T', fields: [{ name: 'a', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x' });
    for (const fn of [
      () => s.updateRow(tb.id, row.id, { a: 'y' }, { expectedVersion: 1 }),
      () => s.deleteRow(tb.id, row.id, { expectedVersion: 1 }),
      () => s.createRow(tb.id, { a: 'y' }, { id: 'mine' }),
      () => s.createTable({ id: 'mine', name: 'U', fields: [] }),
      () => s.auditTrail(tb.id, row.id),
      () => s.createTable({ name: 'L', fields: [{ name: 'l', type: 'link-to-row', options: { table: tb.id } }] }),
    ]) {
      await assert.rejects(fn(), (e) => e instanceof TablesError && e.code === 'unsupported');
    }
    assert.equal((await s.getRow(tb.id, row.id)).values.a, 'x', 'refused writes changed nothing');
  } finally {
    await fake.close();
  }
});

test('nocodb adapter sends an explicit null to clear a field', async () => {
  const fake = await startFakeNocodb();
  try {
    const s = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    const tb = await s.createTable({ name: 'T', fields: [{ name: 'a', type: 'text' }, { name: 'b', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x', b: 'y' });
    await s.updateRow(tb.id, row.id, { a: null });
    const patch = fake.requests.filter((r) => r.method === 'PATCH').at(-1);
    assert.deepEqual(patch.body, [{ Id: Number(row.id), a: null }]);
    assert.ok(JSON.stringify(patch.body).includes('"a":null'));
  } finally {
    await fake.close();
  }
});

test('nocodb adapter maps errors: bad token, unreachable, unknown table', async () => {
  const fake = await startFakeNocodb();
  try {
    const bad = createNocodbTables({ baseUrl: fake.baseUrl, token: 'wrong', baseId: fake.baseId });
    await assert.rejects(bad.listTables(), (e) => e.code === 'upstream' && /401/.test(e.message));
    const good = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    await assert.rejects(good.getTable('missing'), (e) => e.code === 'not_found');
    const down = createNocodbTables({
      baseUrl: 'http://127.0.0.1:1',
      token: 't',
      baseId: 'b',
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await assert.rejects(down.listTables(), (e) => e.code === 'upstream');
    await good.createTable({ name: 'Dup', fields: [] });
    await assert.rejects(good.createTable({ name: 'Dup', fields: [] }), (e) => e.code === 'conflict');
  } finally {
    await fake.close();
  }
});

test('nocodb adapter reports columns it cannot map instead of dropping them silently', async () => {
  const fake = await startFakeNocodb();
  try {
    const id = fake.seedTable({
      title: 'Seeded',
      columns: [
        { title: 'Name', uidt: 'SingleLineText' },
        { title: 'Phone', uidt: 'PhoneNumber' },
        { title: 'Computed', uidt: 'Formula' },
        { title: 'Org', uidt: 'LinkToAnotherRecord' },
        { title: 'Empty', uidt: 'SingleSelect', colOptions: { options: [] } },
      ],
    });
    const s = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    const tb = await s.getTable(id);
    assert.deepEqual(tb.fields.map((f) => f.name), ['Name', 'Phone']);
    assert.deepEqual(tb.unmappedFields.map((f) => f.name), ['Computed', 'Org', 'Empty']);
    assert.match(tb.unmappedFields[1].reason, /link/i);
  } finally {
    await fake.close();
  }
});

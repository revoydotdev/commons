// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNocodbTables } from '../nocodb/tables-adapter.mjs';
import { startFakeNocodb } from '../nocodb/fake-nocodb.mjs';
import { createTablesPlugin } from '../tables/plugin.mjs';
import { createMemoryQuery } from '../tables/store.mjs';
import { runImport, formatReport, tableIdFor, rowIdFor } from '../tables/import/nocodb-import.mjs';

async function setup() {
  const fake = await startFakeNocodb();
  const orgs = fake.seedTable({
    title: 'Orgs',
    columns: [{ title: 'Name', uidt: 'SingleLineText' }],
    rows: [{ Name: 'Local 1' }, { Name: 'Local 2' }],
  });
  const people = fake.seedTable({
    title: 'People',
    columns: [
      { title: 'Name', uidt: 'SingleLineText' },
      { title: 'Email', uidt: 'Email' },
      { title: 'Joined', uidt: 'Date' },
      { title: 'Active', uidt: 'Checkbox' },
      { title: 'Tier', uidt: 'SingleSelect', colOptions: { options: [{ title: 'gold' }, { title: 'silver' }] } },
      { title: 'Tags', uidt: 'MultiSelect', colOptions: { options: [{ title: 'a' }, { title: 'b' }] } },
      { title: 'Org', uidt: 'LinkToAnotherRecord' },
      { title: 'Computed', uidt: 'Formula' },
    ],
    rows: [
      { Name: 'Ann', Email: 'ann@example.org', Joined: '2027-01-02', Active: true, Tier: 'gold', Tags: 'a,b' },
      { Name: 'Bob', Email: null, Joined: null, Active: null, Tier: 'silver', Tags: null },
      { Name: 'Cy', Email: 'cy@example.org' },
    ],
  });
  const source = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
  const native = createTablesPlugin({ query: createMemoryQuery() });
  return { fake, source, native, target: native.tables, ids: { orgs, people } };
}

test('dry run prints a plan, reports unmappable fields, and writes nothing', async () => {
  const { fake, source, target, ids } = await setup();
  try {
    const report = await runImport({ source, target, dryRun: true });
    assert.deepEqual(await target.listTables(), []);
    const people = report.tables.find((t) => t.source.name === 'People');
    assert.equal(people.targetId, tableIdFor(ids.people));
    assert.equal(people.action, 'create');
    assert.equal(people.rows.create, 3);
    assert.deepEqual(people.unmappedFields.map((u) => u.name), ['Org', 'Computed']);
    assert.equal(report.totals.rowsCreated, 5);
    const text = formatReport(report);
    assert.match(text, /dry run, nothing written/);
    assert.match(text, /UNMAPPED "Org" \(LinkToAnotherRecord\)/);
    assert.match(text, /UNMAPPED "Computed" \(Formula\)/);
    assert.match(text, /would create 3/);
    assert.match(text, /Attachment values are copied as references/);
  } finally {
    await fake.close();
  }
});

test('import copies schema and rows; a second run changes nothing', async () => {
  const { fake, source, target, ids } = await setup();
  try {
    const first = await runImport({ source, target });
    assert.equal(first.totals.rowsCreated, 5);
    assert.equal(first.totals.rowsFailed, 0);

    const tb = await target.getTable(tableIdFor(ids.people));
    assert.deepEqual(tb.fields.map((f) => [f.name, f.type]), [
      ['Name', 'text'],
      ['Email', 'email'],
      ['Joined', 'date'],
      ['Active', 'boolean'],
      ['Tier', 'singleSelect'],
      ['Tags', 'multiSelect'],
    ]);
    const ann = await target.getRow(tb.id, rowIdFor(ids.people, 1));
    assert.deepEqual(ann.values, {
      Name: 'Ann',
      Email: 'ann@example.org',
      Joined: '2027-01-02',
      Active: true,
      Tier: 'gold',
      Tags: ['a', 'b'],
    });
    const bob = await target.getRow(tb.id, rowIdFor(ids.people, 2));
    assert.equal(bob.values.Email, null);
    assert.equal((await target.listRows(tb.id)).total, 3);

    const second = await runImport({ source, target });
    assert.equal(second.totals.rowsCreated, 0);
    assert.equal(second.totals.rowsExisting, 5);
    assert.equal(second.tables.every((t) => t.action === 'exists'), true);
    const trail = await target.auditTrail(tb.id, ann.id);
    assert.equal(trail.length, 1);
    assert.equal(trail[0].actor, 'nocodb-import');
  } finally {
    await fake.close();
  }
});

test('an interrupted import resumes without duplicating rows', async () => {
  const { fake, source, native, target, ids } = await setup();
  try {
    let n = 0;
    const flaky = {
      ...target,
      capabilities: target.capabilities,
      async createRow(...args) {
        n += 1;
        if (n === 3) throw new Error('connection reset');
        return target.createRow(...args);
      },
    };
    const partial = await runImport({ source, target: flaky });
    assert.equal(partial.totals.rowsFailed, 1);
    assert.equal(partial.totals.rowsCreated, 4);
    assert.match(formatReport(partial), /ERROR row .*connection reset/);

    const resumed = await runImport({ source, target: native.tables });
    assert.equal(resumed.totals.rowsFailed, 0);
    assert.equal(resumed.totals.rowsCreated, 1);
    assert.equal(resumed.totals.rowsExisting, 4);
    const total = (await target.listRows(tableIdFor(ids.people))).total + (await target.listRows(tableIdFor(ids.orgs))).total;
    assert.equal(total, 5);
  } finally {
    await fake.close();
  }
});

test('re-import leaves native edits alone unless updateExisting is set', async () => {
  const { fake, source, target, ids } = await setup();
  try {
    await runImport({ source, target });
    const tid = tableIdFor(ids.people);
    const rid = rowIdFor(ids.people, 1);
    await target.updateRow(tid, rid, { Name: 'Ann (edited natively)' }, { actor: 'native-admin' });
    const sourceTbl = (await source.listTables()).find((t) => t.name === 'People');
    await source.updateRow(sourceTbl.id, '3', { Name: 'Cy Updated' });

    const safe = await runImport({ source, target });
    assert.equal(safe.totals.rowsUpdated, 0);
    assert.equal((await target.getRow(tid, rid)).values.Name, 'Ann (edited natively)');
    assert.equal((await target.getRow(tid, rowIdFor(ids.people, 3))).values.Name, 'Cy');

    const dry = await runImport({ source, target, updateExisting: true, dryRun: true });
    assert.equal(dry.totals.rowsUpdated, 2);
    assert.equal((await target.getRow(tid, rowIdFor(ids.people, 3))).values.Name, 'Cy', 'dry run wrote nothing');

    const sync = await runImport({ source, target, updateExisting: true });
    assert.equal(sync.totals.rowsUpdated, 2);
    assert.equal((await target.getRow(tid, rowIdFor(ids.people, 3))).values.Name, 'Cy Updated');
    const trail = await target.auditTrail(tid, rowIdFor(ids.people, 3));
    assert.deepEqual(trail.map((e) => e.action), ['create', 'update']);
  } finally {
    await fake.close();
  }
});

test('field conflicts and table-name clashes are reported, not overwritten', async () => {
  const { fake, source, target, ids } = await setup();
  try {
    await target.createTable({ name: 'Orgs', fields: [] }); // same name, different id
    await target.createTable({ id: tableIdFor(ids.people), name: 'People', fields: [{ name: 'Name', type: 'number' }] });
    const report = await runImport({ source, target });
    const orgs = report.tables.find((t) => t.source.name === 'Orgs');
    assert.equal(orgs.action, 'skip');
    assert.match(orgs.errors[0].message, /different table named "Orgs"/);
    const people = report.tables.find((t) => t.source.name === 'People');
    assert.deepEqual(people.fieldConflicts, [{ name: 'Name', source: 'text', target: 'number' }]);
    assert.ok(people.fieldsToAdd.some((f) => f.name === 'Email'));
    const row = await target.getRow(tableIdFor(ids.people), rowIdFor(ids.people, 1));
    assert.equal(row.values.Name, null, 'conflicting field was not written');
    assert.equal(row.values.Email, 'ann@example.org');
  } finally {
    await fake.close();
  }
});

test('import refuses a target without caller-chosen ids', async () => {
  const { fake, source } = await setup();
  try {
    const noIds = createNocodbTables({ baseUrl: fake.baseUrl, token: fake.token, baseId: fake.baseId });
    await assert.rejects(runImport({ source, target: noIds }), (e) => e.code === 'unsupported');
  } finally {
    await fake.close();
  }
});

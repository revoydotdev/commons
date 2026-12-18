// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for tables/v1.
 *
 *   import test from 'node:test';
 *   await runTablesConformance(test, async () => makeFreshService());
 *
 * `t` is node:test's `test` function or a TestContext (anything with
 * `.test(name, opts, fn)`, or callable as t(name, opts, fn)). `makeProvider`
 * must return a fresh, empty tables/v1 service every call.
 *
 * A test that needs a capability the provider reports as false is skipped with
 * the provider's own stated reason (`capabilities().unsupported[key]`), so a
 * gap is visible in test output instead of being faked.
 */

import assert from 'node:assert/strict';
import { TablesError, assertTablesService } from './interface.mjs';

const ALL_TYPES_FIELDS = [
  { name: 'title', type: 'text' },
  { name: 'notes', type: 'longText' },
  { name: 'score', type: 'number' },
  { name: 'active', type: 'boolean' },
  { name: 'joined', type: 'date' },
  { name: 'seen', type: 'datetime' },
  { name: 'tier', type: 'singleSelect', options: { choices: ['gold', 'silver', 'bronze'] } },
  { name: 'tags', type: 'multiSelect', options: { choices: ['a', 'b', 'c'] } },
  { name: 'mail', type: 'email' },
  { name: 'site', type: 'url' },
  { name: 'files', type: 'attachment-ref' },
];

const SAMPLE = {
  title: 'Alpha',
  notes: 'line one\nline two, with "quotes"',
  score: 12.5,
  active: true,
  joined: '2027-03-04',
  seen: '2027-03-04T10:20:30.000Z',
  tier: 'silver',
  tags: ['a', 'c'],
  mail: 'alpha@example.org',
  site: 'https://example.org/a',
  files: [{ ref: 'files/a.pdf', name: 'a.pdf' }],
};

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof TablesError || e?.name === 'TablesError', `expected TablesError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runTablesConformance(t, makeProvider) {
  const fresh = async () => assertTablesService(await makeProvider());
  const probe = await fresh();
  const caps = await probe.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;

  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });

  await sub('creates and lists tables with typed fields', async () => {
    const s = await fresh();
    const made = await s.createTable({ name: 'People', fields: ALL_TYPES_FIELDS });
    assert.equal(made.name, 'People');
    assert.deepEqual(
      made.fields.map((f) => [f.name, f.type]),
      ALL_TYPES_FIELDS.map((f) => [f.name, f.type]),
    );
    assert.deepEqual(made.fields.find((f) => f.name === 'tier').options.choices, ['gold', 'silver', 'bronze']);
    const got = await s.getTable(made.id);
    assert.equal(got.id, made.id);
    const list = await s.listTables();
    assert.ok(list.some((x) => x.id === made.id));
    await rejects(s.getTable('does-not-exist'), 'not_found');
  });

  await sub('rejects bad field definitions', async () => {
    const s = await fresh();
    await rejects(s.createTable({ name: 'X', fields: [{ name: 'a', type: 'text' }, { name: 'a', type: 'number' }] }), 'validation');
    await rejects(s.createTable({ name: 'X', fields: [{ name: 'a', type: 'nope' }] }), 'validation');
    await rejects(s.createTable({ name: 'X', fields: [{ name: 'a', type: 'singleSelect' }] }), 'validation');
  });

  await sub('adds a field to an existing table; existing rows read null', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'T', fields: [{ name: 'a', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x' });
    const after = await s.addField(tb.id, { name: 'b', type: 'number' });
    assert.deepEqual(after.fields.map((f) => f.name), ['a', 'b']);
    const again = await s.getRow(tb.id, row.id);
    assert.equal(again.values.b, null);
    assert.equal(again.values.a, 'x');
  });

  await sub('round-trips every field type', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'People', fields: ALL_TYPES_FIELDS });
    const row = await s.createRow(tb.id, SAMPLE, { actor: 'tester' });
    const got = await s.getRow(tb.id, row.id);
    assert.deepEqual(got.values, SAMPLE);
    const empty = await s.createRow(tb.id, {});
    for (const f of ALL_TYPES_FIELDS) assert.equal((await s.getRow(tb.id, empty.id)).values[f.name], null, f.name);
  });

  await sub('validates values against field types', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'People', fields: ALL_TYPES_FIELDS });
    const bads = [
      { mail: 'not-an-email' },
      { site: 'ftp://example.org' },
      { score: 'twelve' },
      { score: Number.NaN },
      { active: 'yes' },
      { joined: '2027-02-30' },
      { seen: 'yesterday' },
      { tier: 'platinum' },
      { tags: ['a', 'z'] },
      { files: [{ name: 'no ref' }] },
      { nonexistent: 'x' },
      { title: undefined },
    ];
    for (const bad of bads) await rejects(s.createRow(tb.id, bad), 'validation');
  });

  await sub('update is a patch: absent keys untouched', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'People', fields: ALL_TYPES_FIELDS });
    const row = await s.createRow(tb.id, SAMPLE);
    const upd = await s.updateRow(tb.id, row.id, { title: 'Beta' });
    assert.equal(upd.values.title, 'Beta');
    assert.deepEqual({ ...upd.values, title: 'Alpha' }, SAMPLE);
  });

  await sub('setting a field to null clears it, for every type', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'People', fields: ALL_TYPES_FIELDS });
    const row = await s.createRow(tb.id, SAMPLE);
    const cleared = Object.fromEntries(ALL_TYPES_FIELDS.map((f) => [f.name, null]));
    const upd = await s.updateRow(tb.id, row.id, cleared);
    for (const f of ALL_TYPES_FIELDS) assert.equal(upd.values[f.name], null, `${f.name} after update`);
    const got = await s.getRow(tb.id, row.id);
    for (const f of ALL_TYPES_FIELDS) assert.equal(got.values[f.name], null, `${f.name} after re-read`);
    // Clearing one field must not disturb its neighbours.
    const r2 = await s.createRow(tb.id, SAMPLE);
    const u2 = await s.updateRow(tb.id, r2.id, { notes: null });
    assert.equal(u2.values.notes, null);
    assert.equal(u2.values.title, 'Alpha');
    assert.equal((await s.getRow(tb.id, r2.id)).values.notes, null);
  });

  await sub('update and delete of a missing row are not_found', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'T', fields: [{ name: 'a', type: 'text' }] });
    await rejects(s.getRow(tb.id, 'nope'), 'not_found');
    await rejects(s.updateRow(tb.id, 'nope', { a: 'x' }), 'not_found');
    await rejects(s.deleteRow(tb.id, 'nope'), 'not_found');
  });

  await sub('deletes a row', async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'T', fields: [{ name: 'a', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x' });
    await s.deleteRow(tb.id, row.id);
    await rejects(s.getRow(tb.id, row.id), 'not_found');
    assert.equal((await s.listRows(tb.id)).total, 0);
  });

  await sub('lists with filter, sort and pagination', async () => {
    const s = await fresh();
    const tb = await s.createTable({
      name: 'L',
      fields: [
        { name: 'name', type: 'text' },
        { name: 'n', type: 'number' },
        { name: 'tier', type: 'singleSelect', options: { choices: ['x', 'y'] } },
        { name: 'tags', type: 'multiSelect', options: { choices: ['a', 'b'] } },
      ],
    });
    const data = [
      { name: 'Ann', n: 3, tier: 'x', tags: ['a'] },
      { name: 'bob', n: 1, tier: 'y', tags: ['a', 'b'] },
      { name: 'Cy', n: 2, tier: 'x' },
      { name: 'Di', tier: 'y' },
      { name: 'Ed', n: 5, tier: 'x', tags: ['b'] },
    ];
    for (const d of data) await s.createRow(tb.id, d);
    const names = async (q) => (await s.listRows(tb.id, q)).rows.map((r) => r.values.name);

    assert.deepEqual(await names({ filter: [{ field: 'tier', op: 'eq', value: 'x' }], sort: [{ field: 'name' }] }), ['Ann', 'Cy', 'Ed']);
    assert.deepEqual(await names({ filter: [{ field: 'tier', op: 'neq', value: 'x' }], sort: [{ field: 'name' }] }), ['Di', 'bob']);
    assert.deepEqual(await names({ filter: [{ field: 'n', op: 'gt', value: 2 }], sort: [{ field: 'n', dir: 'desc' }] }), ['Ed', 'Ann']);
    assert.deepEqual(await names({ filter: [{ field: 'n', op: 'lte', value: 2 }], sort: [{ field: 'n' }] }), ['bob', 'Cy']);
    assert.deepEqual(await names({ filter: [{ field: 'name', op: 'contains', value: 'AN' }] }), ['Ann']);
    assert.deepEqual(await names({ filter: [{ field: 'tags', op: 'contains', value: 'b' }], sort: [{ field: 'name' }] }), ['Ed', 'bob']);
    assert.deepEqual(await names({ filter: [{ field: 'tier', op: 'in', value: ['y'] }], sort: [{ field: 'name' }] }), ['Di', 'bob']);
    assert.deepEqual(await names({ filter: [{ field: 'n', op: 'isNull' }] }), ['Di']);
    assert.equal((await names({ filter: [{ field: 'n', op: 'notNull' }] })).length, 4);
    // nulls last in both directions
    assert.equal((await names({ sort: [{ field: 'n' }] })).at(-1), 'Di');
    assert.equal((await names({ sort: [{ field: 'n', dir: 'desc' }] })).at(-1), 'Di');
    // multi-key sort
    assert.deepEqual(await names({ sort: [{ field: 'tier' }, { field: 'n', dir: 'desc' }] }), ['Ed', 'Ann', 'Cy', 'bob', 'Di']);
    // pagination
    const page = await s.listRows(tb.id, { sort: [{ field: 'n' }], limit: 2, offset: 1 });
    assert.equal(page.total, 5);
    assert.deepEqual(page.rows.map((r) => r.values.name), ['Cy', 'Ann']);
    const filteredPage = await s.listRows(tb.id, { filter: [{ field: 'tier', op: 'eq', value: 'x' }], sort: [{ field: 'name' }], limit: 1, offset: 2 });
    assert.equal(filteredPage.total, 3);
    assert.deepEqual(filteredPage.rows.map((r) => r.values.name), ['Ed']);
    await rejects(s.listRows(tb.id, { filter: [{ field: 'zzz', op: 'eq', value: 1 }] }), 'validation');
    await rejects(s.listRows(tb.id, { filter: [{ field: 'n', op: 'regex', value: 1 }] }), 'validation');
  });

  await sub('exports CSV with header, escaping and clears', async () => {
    const s = await fresh();
    const tb = await s.createTable({
      name: 'C',
      fields: [
        { name: 'name', type: 'text' },
        { name: 'note', type: 'longText' },
        { name: 'tags', type: 'multiSelect', options: { choices: ['a', 'b'] } },
        { name: 'n', type: 'number' },
      ],
    });
    await s.createRow(tb.id, { name: 'Ann', note: 'say "hi",\nbye', tags: ['a', 'b'], n: -3 });
    await s.createRow(tb.id, { name: '=SUM(A1)' });
    const csv = await s.exportCsv(tb.id);
    const lines = csv.split('\r\n');
    assert.equal(lines[0], 'id,version,name,note,tags,n');
    assert.ok(csv.includes('"say ""hi"",\nbye"'), 'quotes and newlines escaped');
    assert.ok(csv.includes('a; b'), 'multi values joined');
    assert.ok(csv.includes(',-3'), 'negative numbers are not mangled');
    assert.ok(csv.includes("'=SUM(A1)"), 'formula-looking text is neutralised');
    assert.ok(csv.endsWith('\r\n'));
  });

  await sub('records an audit trail: who, what, when', needs('audit'), async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'A', fields: [{ name: 'a', type: 'text' }, { name: 'b', type: 'number' }] });
    const row = await s.createRow(tb.id, { a: 'one', b: 1 }, { actor: 'alice' });
    await s.updateRow(tb.id, row.id, { a: 'two' }, { actor: 'bob' });
    await s.updateRow(tb.id, row.id, { a: null }, { actor: 'carol' });
    await s.updateRow(tb.id, row.id, { b: 1 }, { actor: 'nobody' }); // no change: no entry
    await s.deleteRow(tb.id, row.id, { actor: 'dave' });
    const trail = await s.auditTrail(tb.id, row.id);
    assert.deepEqual(trail.map((e) => [e.action, e.actor]), [['create', 'alice'], ['update', 'bob'], ['update', 'carol'], ['delete', 'dave']]);
    assert.deepEqual(trail[0].changes, [{ field: 'a', before: null, after: 'one' }, { field: 'b', before: null, after: 1 }]);
    assert.deepEqual(trail[1].changes, [{ field: 'a', before: 'one', after: 'two' }]);
    assert.deepEqual(trail[2].changes, [{ field: 'a', before: 'two', after: null }]);
    assert.deepEqual(trail[3].changes, [{ field: 'b', before: 1, after: null }]);
    assert.deepEqual(trail.map((e) => e.version), [1, 2, 3, 3]);
    for (const e of trail) assert.ok(!Number.isNaN(Date.parse(e.at)));
    const times = trail.map((e) => Date.parse(e.at));
    assert.deepEqual(times, [...times].sort((x, y) => x - y));
  });

  await sub('audit trail is unavailable, not empty, when unsupported', caps.audit ? { skip: 'provider supports audit' } : {}, async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'A', fields: [{ name: 'a', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x' });
    await rejects(s.auditTrail(tb.id, row.id), 'unsupported');
  });

  await sub('optimistic concurrency: stale version conflicts, fresh succeeds', needs('optimisticConcurrency'), async () => {
    const s = await fresh();
    const tb = await s.createTable({ name: 'V', fields: [{ name: 'a', type: 'text' }] });
    const row = await s.createRow(tb.id, { a: 'x' });
    assert.equal(row.version, 1);
    const u1 = await s.updateRow(tb.id, row.id, { a: 'y' }, { expectedVersion: 1 });
    assert.equal(u1.version, 2);
    await rejects(s.updateRow(tb.id, row.id, { a: 'z' }, { expectedVersion: 1 }), 'conflict');
    await rejects(s.deleteRow(tb.id, row.id, { expectedVersion: 1 }), 'conflict');
    assert.equal((await s.getRow(tb.id, row.id)).values.a, 'y');
    const u2 = await s.updateRow(tb.id, row.id, { a: 'z' }, { expectedVersion: 2 });
    assert.equal(u2.version, 3);
    await s.deleteRow(tb.id, row.id, { expectedVersion: 3 });
    // Two writers racing on the same expected version: exactly one wins.
    const r2 = await s.createRow(tb.id, { a: 'start' });
    const results = await Promise.allSettled([
      s.updateRow(tb.id, r2.id, { a: 'p' }, { expectedVersion: 1 }),
      s.updateRow(tb.id, r2.id, { a: 'q' }, { expectedVersion: 1 }),
    ]);
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
  });

  await sub('link-to-row stores ids and rejects dangling targets', needs('linkToRow'), async () => {
    const s = await fresh();
    const orgs = await s.createTable({ name: 'Orgs', fields: [{ name: 'name', type: 'text' }] });
    const people = await s.createTable({
      name: 'Ppl',
      fields: [{ name: 'name', type: 'text' }, { name: 'orgs', type: 'link-to-row', options: { table: orgs.id } }],
    });
    const o1 = await s.createRow(orgs.id, { name: 'Local 1' });
    const o2 = await s.createRow(orgs.id, { name: 'Local 2' });
    const p = await s.createRow(people.id, { name: 'Ann', orgs: [o1.id, o2.id] });
    assert.deepEqual((await s.getRow(people.id, p.id)).values.orgs, [o1.id, o2.id]);
    await rejects(s.createRow(people.id, { orgs: ['missing'] }), 'validation');
    await rejects(s.createTable({ name: 'Bad', fields: [{ name: 'x', type: 'link-to-row', options: { table: 'no-such-table' } }] }), 'validation');
    const cleared = await s.updateRow(people.id, p.id, { orgs: null });
    assert.equal(cleared.values.orgs, null);
  });

  await sub('caller-chosen ids make creation idempotent-friendly', needs('callerIds'), async () => {
    const s = await fresh();
    const tb = await s.createTable({ id: 'tbl_fixed', name: 'F', fields: [{ name: 'a', type: 'text' }] });
    assert.equal(tb.id, 'tbl_fixed');
    const row = await s.createRow(tb.id, { a: 'x' }, { id: 'row_fixed' });
    assert.equal(row.id, 'row_fixed');
    await rejects(s.createRow(tb.id, { a: 'y' }, { id: 'row_fixed' }), 'conflict');
    await rejects(s.createTable({ id: 'tbl_fixed', name: 'F2', fields: [] }), 'conflict');
  });
}

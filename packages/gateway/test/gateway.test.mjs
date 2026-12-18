// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
import test from 'node:test';
import assert from 'node:assert/strict';

import { GatewayConfigError, GatewayError, createGateway, createLoader, decodeId, encodeId } from '../src/index.mjs';
import { CRED, captioner, editor, nobody, policy, reader, run, setup, viewerOf } from './helpers.mjs';

const typeNames = async (gw, viewer) => {
  const r = await run(gw, '{ __schema { types { name } } }', viewer);
  assert.equal(r.errors, undefined);
  return r.data.__schema.types.map((t) => t.name);
};

test('an org that enabled only tables has no compute types or fields', async () => {
  const { gw } = setup({ compute: false });
  const names = await typeNames(gw, nobody);
  assert.ok(names.includes('TablesRow'));
  assert.ok(!names.some((n) => n.startsWith('Compute')), 'no Compute* types');
  const r = await run(gw, '{ computeCapacity { capability } }', editor);
  assert.match(r.errors[0].message, /Cannot query field "computeCapacity"/);
  assert.deepEqual(gw.describe().skipped.map((s) => s.interface), ['ai-inference/v1']);
});

test('enabling both interfaces exposes both, and tables-less orgs see no tables types', async () => {
  const both = await typeNames(setup().gw, nobody);
  assert.ok(both.includes('TablesRow') && both.includes('ComputeCapacity'));
  const onlyCompute = await typeNames(setup({ tables: false }).gw, nobody);
  assert.ok(onlyCompute.includes('ComputeCapacity'));
  assert.ok(!onlyCompute.some((n) => n.startsWith('Tables')));
});

test('nothing but the base schema when no interface is configured', async () => {
  const { gw } = setup({ tables: false, compute: false });
  const r = await run(gw, '{ capabilities { interface } }');
  assert.deepEqual(r.data.capabilities, []);
  assert.ok(!(await typeNames(gw, nobody)).some((n) => /^(Tables|Compute)/.test(n)));
});

test('viewer is required, except for the public allow-list', async () => {
  const { gw } = setup();
  const anon = await run(gw, '{ viewer { id } }');
  assert.equal(anon.errors[0].extensions.code, 'UNAUTHENTICATED');
  const pub = await run(gw, '{ capabilities { interface provider { id kind } status sovereignty } sovereignty }');
  assert.equal(pub.errors, undefined);
  assert.deepEqual(pub.data.capabilities.map((c) => c.interface).sort(), ['ai-inference/v1', 'tables/v1']);
  const tables = pub.data.capabilities.find((c) => c.interface === 'tables/v1');
  assert.equal(tables.provider.kind, 'bespoke');
  assert.ok(['ok', 'degraded', 'down', 'unknown'].includes(tables.status));
  assert.equal(pub.data.sovereignty.status, 'unknown');
  const denied = await run(gw, '{ tables { id } }');
  assert.equal(denied.errors[0].extensions.code, 'UNAUTHENTICATED');
});

test('publicFields can be narrowed: an operator who removes them gets a viewer requirement', async () => {
  const { gw } = setup({ gateway: { publicFields: [] } });
  const r = await run(gw, '{ capabilities { interface } }');
  assert.equal(r.errors[0].extensions.code, 'UNAUTHENTICATED');
});

test('access follows cap grants: no grant is denied, read allows reads, edit allows writes', async () => {
  const { gw, tablesPlugin } = setup();
  const t = await tablesPlugin.tables.createTable({ name: 'People', fields: [{ name: 'Name', type: 'text' }] });
  const denied = await run(gw, '{ tables { id } }', nobody);
  assert.equal(denied.errors[0].extensions.code, 'FORBIDDEN');
  assert.equal(denied.errors[0].message, 'Access denied');

  const list = await run(gw, '{ tables { id name fields { name type } } }', reader);
  assert.equal(list.errors, undefined);
  assert.equal(list.data.tables[0].name, 'People');
  assert.deepEqual(list.data.tables[0].fields, [{ name: 'Name', type: 'text' }]);

  const tableId = list.data.tables[0].id;
  assert.equal(decodeId(tableId).localId, t.id);
  const create = 'mutation($t: ID!) { tablesCreateRow(table: $t, values: {Name: "Ada"}) { id version values } }';
  const asReader = await run(gw, create, reader, { t: tableId });
  assert.equal(asReader.errors[0].extensions.code, 'FORBIDDEN');
  const asEditor = await run(gw, create, editor, { t: tableId });
  assert.equal(asEditor.errors, undefined);
  assert.deepEqual(asEditor.data.tablesCreateRow.values, { Name: 'Ada' });
  assert.equal(asEditor.data.tablesCreateRow.version, 1);
  // The actor reaches the provider's audit trail, taken from the viewer and not from input.
  const { localId } = decodeId(asEditor.data.tablesCreateRow.id);
  const rowId = decodeURIComponent(localId.split('/')[1]);
  assert.equal((await tablesPlugin.tables.auditTrail(t.id, rowId))[0].actor, 'editor');
});

test('node(id) round-trips through the owning module and applies its access rule', async () => {
  const ctx = setup();
  const t = await ctx.tablesPlugin.tables.createTable({ name: 'People', fields: [{ name: 'Name', type: 'text' }] });
  const tid = encodeId('tables.table', t.id);
  const row = await run(ctx.gw, 'mutation($t: ID!) { tablesCreateRow(table: $t, values: {Name: "Grace"}) { id } }', editor, { t: tid });
  const rowId = row.data.tablesCreateRow.id;

  const q = 'query($id: ID!) { node(id: $id) { __typename id ... on TablesRow { values table { name } } ... on TablesTable { name } } }';
  const viaNode = await run(ctx.gw, q, reader, { id: rowId });
  assert.equal(viaNode.errors, undefined);
  assert.deepEqual(viaNode.data.node, { __typename: 'TablesRow', id: rowId, values: { Name: 'Grace' }, table: { name: 'People' } });
  const tableNode = await run(ctx.gw, q, reader, { id: tid });
  assert.equal(tableNode.data.node.__typename, 'TablesTable');
  assert.equal(tableNode.data.node.id, tid);

  assert.equal((await run(ctx.gw, q, nobody, { id: rowId })).errors[0].extensions.code, 'FORBIDDEN');
  assert.equal((await run(ctx.gw, q, null, { id: rowId })).errors[0].extensions.code, 'UNAUTHENTICATED');
  for (const bad of ['not-an-id', encodeId('nope.thing', 'x'), encodeId('tables.row', 'missing/row'), encodeId('tables.table', 'ghost')]) {
    const r = await run(ctx.gw, q, reader, { id: bad });
    assert.equal(r.errors, undefined, bad);
    assert.equal(r.data.node, null, bad);
  }
});

test('ids: canonical encoding only', () => {
  const id = encodeId('tables.row', 'a:b/c');
  assert.deepEqual(decodeId(id), { prefix: 'tables.row', localId: 'a:b/c' });
  assert.equal(decodeId(`${id}=`), null);
  assert.equal(decodeId(Buffer.from('nocolon').toString('base64url')), null);
  assert.equal(decodeId(''), null);
  assert.equal(decodeId(42), null);
  assert.throws(() => encodeId('Bad Prefix', 'x'));
});

test('provider errors the caller caused are safe messages; others are redacted with a correlation id', async () => {
  const { gw, tablesPlugin, logs } = setup();
  const t = await tablesPlugin.tables.createTable({ name: 'T', fields: [{ name: 'N', type: 'number' }] });
  const tid = encodeId('tables.table', t.id);
  const bad = await run(gw, 'mutation($t: ID!) { tablesCreateRow(table: $t, values: {N: "x"}) { id } }', editor, { t: tid });
  assert.equal(bad.errors[0].extensions.code, 'BAD_USER_INPUT');
  const missing = await run(gw, 'mutation($i: ID!) { tablesDeleteRow(id: $i) }', editor, { i: encodeId('tables.row', `${t.id}/none`) });
  assert.equal(missing.errors[0].extensions.code, 'NOT_FOUND');
  assert.equal(logs.length, 0);

  const failing = createGateway({
    registry: setup().registry,
    schemaModules: [{
      interface: 'tables/v1',
      typeDefs: 'extend type Query { boom: String }',
      access: { 'Query.boom': 'authenticated' },
      resolvers: () => ({
        Query: {
          boom: () => {
            throw new Error('connect ECONNREFUSED postgres://svc:' + 'hunter2' + '@db.example.org:5432/x; Authorization: Bearer abc.def.ghi token=sekrit');
          },
        },
      }),
    }],
    policy,
    logger: { error: (e) => logs.push(e) },
  });
  const r = await failing.execute({ query: '{ boom }', viewer: nobody });
  const err = r.errors[0];
  assert.match(err.message, /^Internal error \(ref: [0-9a-f-]{36}\)$/);
  assert.equal(err.extensions.code, 'INTERNAL');
  assert.ok(!JSON.stringify(r).includes('hunter2') && !JSON.stringify(r).includes('ECONNREFUSED'));
  assert.equal(logs.length, 1);
  assert.equal(logs[0].correlationId, err.extensions.correlationId);
  const logged = JSON.stringify(logs[0]);
  for (const secret of ['hunter2', 'abc.def.ghi', 'sekrit']) assert.ok(!logged.includes(secret), `log must not contain ${secret}`);
  assert.match(logged, /ECONNREFUSED/);
});

// A tiny module with a recursive type, to exercise the limits.
const loopModule = {
  interface: 'tables/v1',
  typeDefs: `
    type LoopThing { name: String, child: LoopThing, kids(limit: Int): [LoopThing!]! }
    extend type Query { loop: LoopThing, loops(limit: Int): [LoopThing!]! }
  `,
  access: { 'Query.loop': 'authenticated', 'Query.loops': 'authenticated' },
  resolvers: () => {
    const thing = () => ({ name: 'x' });
    return { Query: { loop: () => thing(), loops: () => [] }, LoopThing: { child: () => thing(), kids: () => [] } };
  },
};

test('depth and cost limits reject before any resolver runs', async () => {
  const { gw } = setup({ schemaModules: [loopModule], gateway: { limits: { maxDepth: 4, maxCost: 100 } } });
  const ok = await run(gw, '{ loop { child { child { name } } } }', nobody);
  assert.equal(ok.errors, undefined);
  const deep = await run(gw, '{ loop { child { child { child { name } } } } }', nobody);
  assert.equal(deep.errors[0].extensions.code, 'QUERY_TOO_DEEP');
  assert.equal(deep.data, undefined);
  const viaFragments = await run(gw, 'query { loop { ...A } } fragment A on LoopThing { child { ...B } } fragment B on LoopThing { child { child { name } } }', nobody);
  assert.equal(viaFragments.errors[0].extensions.code, 'QUERY_TOO_DEEP');
  const costly = await run(gw, '{ loops(limit: 50) { kids(limit: 50) { name } } }', nobody);
  assert.equal(costly.errors[0].extensions.code, 'QUERY_TOO_COSTLY');
  const viaVariable = await run(gw, 'query($n: Int) { loops(limit: $n) { kids(limit: 100) { name } } }', nobody, { n: 5 });
  assert.equal(viaVariable.errors[0].extensions.code, 'QUERY_TOO_COSTLY');
  const small = await run(gw, '{ loops(limit: 2) { kids(limit: 3) { name } } }', nobody);
  assert.equal(small.errors, undefined);
});

test('a fragment-heavy query is analysed in linear time', async () => {
  const { gw } = setup({ schemaModules: [loopModule], gateway: { limits: { maxDepth: 100, maxCost: 1e9 } } });
  const n = 40;
  const frags = Array.from({ length: n }, (_, i) => `fragment F${i} on LoopThing { child { ...F${i + 1} } other: child { ...F${i + 1} } }`).join(' ');
  const started = Date.now();
  await run(gw, `{ loop { ...F0 } } ${frags} fragment F${n} on LoopThing { name }`, nobody);
  assert.ok(Date.now() - started < 2000);
});

test('introspection can be switched off and no longer leaks field suggestions', async () => {
  const { gw } = setup({ gateway: { introspection: false } });
  const r = await run(gw, '{ __schema { types { name } } }', nobody);
  assert.match(r.errors[0].message, /introspection/i);
  const typo = await run(gw, '{ tablez { id } }', reader);
  assert.ok(!/Did you mean/.test(typo.errors[0].message));
  assert.equal((await run(gw, '{ __typename }', nobody)).data.__typename, 'Query');
});

test('malformed requests and subscriptions are refused', async () => {
  const { gw } = setup();
  assert.ok((await gw.execute({ query: '' })).errors);
  assert.ok((await gw.execute({ query: '{ viewer { ' , viewer: nobody })).errors);
  assert.ok((await gw.execute({ query: '{ viewer { id } }', variables: [], viewer: nobody })).errors);
  assert.ok((await run(gw, 'subscription { x }', nobody)).errors);
  assert.ok((await gw.execute({ query: '{ viewer { id } }', viewer: { id: '' } })).errors);
});

test('viewer reflects the principal derived from groups', async () => {
  const { gw } = setup();
  const r = await run(gw, '{ viewer { id role isAdmin capabilities } }', viewerOf('a', ['org-admins', 'cap-tables-read']));
  assert.deepEqual(r.data.viewer, { id: 'a', role: 'admin', isAdmin: true, capabilities: ['tables-read'] });
});

test('compute: ai grants gate job submission per group, and the summary leaks no node data', async () => {
  const { gw, aiGovernance, computePlugin } = setup();
  const submit = 'mutation { computeSubmitJob(input: { capability: "ai-captions", groupId: "g1", payloadRef: "ref-1" }) { jobId status hardwareOwner reason result } }';

  assert.equal((await run(gw, submit, captioner)).errors[0].extensions.code, 'FORBIDDEN', 'grant is off by default');
  aiGovernance.setGrant({ actor: { id: 'root', isAdmin: true }, groupId: 'g1', capability: 'ai-captions', enabled: true });
  assert.equal((await run(gw, submit, nobody)).errors[0].extensions.code, 'FORBIDDEN', 'not in the group');
  const other = viewerOf('x', ['org-members', 'proj-g2']);
  assert.equal((await run(gw, submit, other)).errors[0].extensions.code, 'FORBIDDEN', 'other group');
  assert.equal((await run(gw, submit.replace('ai-captions', 'ai-translation'), captioner)).errors[0].extensions.code, 'FORBIDDEN', 'other capability');
  assert.equal((await run(gw, submit.replace('ai-captions', 'made-up'), captioner)).errors[0].extensions.code, 'FORBIDDEN');

  const none = await run(gw, submit, captioner);
  assert.equal(none.data.computeSubmitJob.status, 'no_owned_capacity');
  assert.equal(none.data.computeSubmitJob.reason, 'No owned hardware could take the job and the group policy is owned-only.');

  const reg = await computePlugin.inference.registerNode({
    nodeId: 'node-private-7', hardwareOwner: 'member',
    capabilities: [{ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', endpoint: 'ws://203.0.113.9:2701' }],
  }, CRED);
  assert.equal(reg.ok, true);
  const done = await run(gw, submit, captioner);
  assert.equal(done.data.computeSubmitJob.status, 'completed');
  assert.equal(done.data.computeSubmitJob.hardwareOwner, 'member');
  assert.deepEqual(done.data.computeSubmitJob.result, { text: 'hello' });

  const cap = await run(gw, '{ computeCapacity { capability registered available freeSlots byOwner models { model available } } }', nobody);
  assert.equal(cap.errors, undefined);
  assert.equal(cap.data.computeCapacity[0].available, 1);
  const wire = JSON.stringify([cap, done, none]);
  for (const leak of ['node-private-7', '203.0.113.9', CRED]) assert.ok(!wire.includes(leak), `must not expose ${leak}`);

  const grants = await run(gw, '{ computeMyGrants { groupId capability enabled hardwarePolicy } }', captioner);
  assert.deepEqual(grants.data.computeMyGrants.filter((g) => g.enabled).map((g) => g.capability), ['ai-captions']);
  assert.ok(grants.data.computeMyGrants.every((g) => g.groupId === 'g1'));
  const foreign = await run(gw, '{ computeMyGrants(groupId: "g2") { capability } }', captioner);
  assert.equal(foreign.errors[0].extensions.code, 'FORBIDDEN');
});

const linkModule = {
  requires: ['tables/v1', 'ai-inference/v1'],
  typeDefs: 'extend type TablesTable { computeAvailable: Int! }',
  access: { 'TablesTable.computeAvailable': 'ai-captions' },
  resolvers: ({ providers }) => ({
    TablesTable: {
      computeAvailable: () => Object.values(providers['ai-inference/v1'].inference.capacity()).reduce((n, c) => n + c.owned.available, 0),
    },
  }),
};

test('a link module loads only when every interface it needs is enabled, and guards its own fields', async () => {
  const both = setup({ linkModules: [linkModule] });
  assert.ok((await typeNames(both.gw, nobody)).includes('TablesTable'));
  assert.deepEqual(both.gw.describe().links, [['tables/v1', 'ai-inference/v1']]);
  const t = await both.tablesPlugin.tables.createTable({ name: 'T', fields: [{ name: 'N', type: 'text' }] });
  const q = `{ tables { computeAvailable } }`;
  assert.equal((await run(both.gw, q, reader)).errors[0].extensions.code, 'FORBIDDEN', 'tables access does not imply the link field');
  both.aiGovernance.setGrant({ actor: { id: 'root', isAdmin: true }, groupId: 'g1', capability: 'ai-captions', enabled: true });
  const ok = await run(both.gw, q, viewerOf('r', ['cap-tables-read', 'proj-g1']));
  assert.equal(ok.errors, undefined);
  assert.equal(ok.data.tables.length, 1);
  assert.ok(t);

  const onlyTables = setup({ compute: false, linkModules: [linkModule] });
  const r = await run(onlyTables.gw, '{ tables { computeAvailable } }', reader);
  assert.match(r.errors[0].message, /Cannot query field "computeAvailable"/);
  assert.equal(onlyTables.gw.describe().links.length, 0);
  assert.match(onlyTables.gw.describe().skipped.at(-1).reason, /ai-inference\/v1/);
});

test('startup fails clearly on collisions, missing access rules and bad modules', () => {
  const { registry } = setup();
  const make = (mods, links = []) => () => createGateway({ registry, schemaModules: mods, linkModules: links, policy });
  const mod = (over = {}) => ({
    interface: 'tables/v1',
    typeDefs: 'type Thing { a: String } extend type Query { thing: Thing }',
    access: { 'Query.thing': 'authenticated' },
    resolvers: () => ({ Query: { thing: () => ({ a: 'x' }) } }),
    ...over,
  });
  assert.doesNotThrow(make([mod()]));

  const clash = { ...mod({ interface: 'ai-inference/v1', typeDefs: 'type Thing { b: String } extend type Query { other: Thing }', access: { 'Query.other': 'authenticated' }, resolvers: () => ({ Query: { other: () => null } }) }) };
  assert.throws(make([mod(), clash]), (e) => e instanceof GatewayConfigError && /type "Thing" is defined by both schema:tables\/v1 and schema:ai-inference\/v1/.test(e.message));

  const sameField = mod({ interface: 'ai-inference/v1', typeDefs: 'extend type Query { thing: String }', access: { 'Query.thing': 'authenticated' }, resolvers: () => ({ Query: { thing: () => 'x' } }) });
  assert.throws(make([mod(), sameField]), /field "Query.thing" is declared by both/);

  assert.throws(make([mod({ access: {} })]), /no access rule for Query.thing; root fields are denied by default/);
  assert.throws(make([mod({ access: { 'Query.thing': 'authenticated', 'Query.typo': 'authenticated' } })]), /does not match a field this module declares/);
  assert.throws(make([mod({ resolvers: () => ({ Query: {} }) })]), /no resolver for Query.thing/);
  assert.throws(make([mod({ resolvers: () => ({ Query: { thing: () => 1, nope: () => 1 } }) })]), /unknown field Query.nope/);
  assert.throws(make([mod({ resolvers: () => ({ Query: { thing: () => 1 }, Query2: {} }) })]), /unknown type "Query2"/);
  assert.throws(make([mod({ typeDefs: 'type Query { x: Int }' })]), /must not define Query/);
  assert.throws(make([mod({ typeDefs: 'type Thing {{' })]), /do not parse/);
  assert.throws(make([mod({ typeDefs: 'type Thing { a: String } extend type Query { thing: Thing } extend type Subscription { s: Int }' })]), /Subscription is not supported/);
  assert.throws(make([mod({ typeDefs: 'type Thing implements Node { id: ID! } extend type Query { thing: Thing }' })]), /implements Node but its module does not list it/);
  assert.throws(make([mod({ typeDefs: 'extend type Other { x: Int } extend type Query { thing: Int }' })]), /extends "Other", which it does not own/);
  assert.throws(make([mod(), mod()]), /two schema modules were supplied/);
  assert.throws(make([{ interface: 'tables/v1', typeDefs: 'type A { a: Int }', resolvers: () => ({}) }]), /access map is required/);
  const link = { requires: ['tables/v1'], typeDefs: 'extend type Missing { x: Int }', access: {}, resolvers: () => ({}) };
  assert.throws(make([mod()], [link]), /no enabled module defines/);
  assert.throws(() => createGateway({ schemaModules: [] }), /requires a capability registry/);
});

test('node types must have a Node.<Type> access rule', () => {
  const { registry } = setup();
  const mod = {
    interface: 'tables/v1',
    typeDefs: 'type Doc implements Node { id: ID! } extend type Query { doc: Doc }',
    access: { 'Query.doc': 'authenticated' },
    resolvers: () => ({ Query: { doc: () => null } }),
    nodes: { Doc: { prefix: 'x.doc', load: () => null } },
  };
  assert.throws(() => createGateway({ registry, schemaModules: [mod], policy }), /no access rule for Node.Doc/);
  const ok = { ...mod, access: { ...mod.access, 'Node.Doc': 'authenticated' } };
  assert.doesNotThrow(() => createGateway({ registry, schemaModules: [ok], policy }));
});

test('a function access rule that throws, or returns junk, denies', async () => {
  const { registry } = setup();
  const mk = (rule) => createGateway({
    registry,
    policy,
    schemaModules: [{
      interface: 'tables/v1',
      typeDefs: 'extend type Query { guarded: String }',
      access: { 'Query.guarded': rule },
      resolvers: () => ({ Query: { guarded: () => 'secret' } }),
    }],
  });
  for (const rule of [() => { throw new Error('x'); }, () => 42, () => 'unknown-grant', () => 'ai-nonsense', 'cap-never-held']) {
    const r = await mk(rule).execute({ query: '{ guarded }', viewer: nobody });
    assert.equal(r.errors[0].extensions.code, 'FORBIDDEN');
    assert.equal(r.data.guarded, null);
  }
});

test('GatewayError messages reach the caller unchanged', async () => {
  const { registry } = setup();
  const gw = createGateway({
    registry,
    policy,
    schemaModules: [{
      interface: 'tables/v1',
      typeDefs: 'extend type Query { teapot: String }',
      access: { 'Query.teapot': 'authenticated' },
      resolvers: () => ({ Query: { teapot: () => { throw new GatewayError('TEAPOT', 'short and stout'); } } }),
    }],
  });
  const r = await gw.execute({ query: '{ teapot }', viewer: nobody });
  assert.deepEqual([r.errors[0].message, r.errors[0].extensions.code], ['short and stout', 'TEAPOT']);
});

test('loader batches calls made in the same tick and caches per key', async () => {
  const calls = [];
  const loader = createLoader(async (keys) => { calls.push(keys); return keys.map((k) => k * 2); });
  const [a, b, c] = await Promise.all([loader.load(1), loader.load(2), loader.load(1)]);
  assert.deepEqual([a, b, c], [2, 4, 2]);
  assert.deepEqual(calls, [[1, 2]]);
  assert.equal(await loader.load(2), 4);
  assert.equal(calls.length, 1);
  const failing = createLoader(async (keys) => keys.map((k) => (k === 2 ? new Error('no') : k)));
  const settled = await Promise.allSettled([failing.load(1), failing.load(2)]);
  assert.deepEqual(settled.map((s) => s.status), ['fulfilled', 'rejected']);
  const wrong = createLoader(async () => []);
  await assert.rejects(wrong.load(1), /one value per key/);
});

test('rows of one table resolved in a single query share one table lookup', async () => {
  const { gw, tablesPlugin } = setup();
  const t = await tablesPlugin.tables.createTable({ name: 'T', fields: [{ name: 'N', type: 'text' }] });
  for (const n of ['a', 'b', 'c']) await tablesPlugin.tables.createRow(t.id, { N: n }, {});
  let getTableCalls = 0;
  const original = tablesPlugin.tables.getTable;
  tablesPlugin.tables.getTable = (...args) => { getTableCalls += 1; return original(...args); };
  const r = await run(gw, 'query($t: ID!) { tablesRows(table: $t) { total rows { table { name } } } }', reader, { t: encodeId('tables.table', t.id) });
  assert.equal(r.errors, undefined);
  assert.equal(r.data.tablesRows.total, 3);
  assert.ok(r.data.tablesRows.rows.every((x) => x.table.name === 'T'));
  assert.equal(getTableCalls, 1, 'three rows, one table lookup');
});

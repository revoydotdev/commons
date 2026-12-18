// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * POST /graphql over real HTTP: schema composed from the enabled interfaces, discovery of
 * plugins/<id>/graphql.mjs, viewer from a bearer token, enforcement, limits, redaction.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCommonsApp } from '../src/app.mjs';
import { createInMemoryIdentityAdapter } from '../../../packages/core/src/identity.mjs';
import { createMemoryQuery } from '../../../plugins/tables/store.mjs';

const baseConfig = {
  org: {
    name: 'Example Civic Network', shortName: 'Example', slug: 'example', domain: 'example.org',
    portalUrl: 'https://portal.example.org', cloudUrl: 'https://cloud.example.org',
  },
  policy: { roleGroups: { admins: 'org-admins', members: 'org-members' }, siloPrefix: 'proj-', capabilityPrefix: 'cap-', superAdmins: [] },
};
// A plugins directory with nothing in it: discovery finds no modules, so a test supplies its own.
const emptyPlugins = () => mkdtempSync(path.join(tmpdir(), 'commons-gw-'));
const TOKENS = { reader: 'reader-token-0123456789abcdef', editor: 'editor-token-0123456789abcdef', plain: 'plain-token-0123456789abcdef' };
const secrets = { viewerTokens: TOKENS, adminToken: 'admin-token-0123456789abcdef' };

function identity() {
  const id = createInMemoryIdentityAdapter();
  id.provisionUser({ username: 'reader', email: 'reader@example.org', groups: ['org-members', 'cap-tables-read', 'proj-g1'] });
  id.provisionUser({ username: 'editor', email: 'editor@example.org', groups: ['org-members', 'cap-tables-read', 'cap-tables-edit'] });
  id.provisionUser({ username: 'plain', email: 'plain@example.org', groups: ['org-members'] });
  return id;
}

async function start({ enabled = ['tables-native', 'compute'], providers, gateway = {}, options } = {}) {
  const capabilityProviders = providers ?? Object.fromEntries(
    [['tables/v1', 'tables-native'], ['ai-inference/v1', 'compute']].filter(([, p]) => enabled.includes(p)),
  );
  const app = createCommonsApp({
    config: { ...baseConfig, capabilityProviders, gateway },
    enabledPlugins: enabled,
    query: createMemoryQuery(),
    identity: identity(),
    secrets,
    gateway: options,
  });
  const server = await app.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${server.address().port}`;
  const gql = async (query, { token, variables, headers = {} } = {}) => {
    const res = await fetch(`${base}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify({ query, variables }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, base, gql };
}

test('an org that enables only tables gets no compute types; enabling both gets both', async () => {
  const introspect = '{ __schema { types { name } } }';
  const one = await start({ enabled: ['tables-native'] });
  try {
    const names = (await one.gql(introspect)).body.data.__schema.types.map((t) => t.name);
    assert.ok(names.includes('TablesRow'));
    assert.ok(!names.some((n) => n.startsWith('Compute')));
  } finally {
    await one.app.close();
  }
  const both = await start();
  try {
    const names = (await both.gql(introspect)).body.data.__schema.types.map((t) => t.name);
    assert.ok(names.includes('TablesRow') && names.includes('ComputeJobResult'));
    const caps = (await both.gql('{ capabilities { interface provider { id kind } } }')).body.data.capabilities;
    assert.deepEqual(caps.map((c) => c.interface).sort(), ['ai-inference/v1', 'tables/v1']);
  } finally {
    await both.app.close();
  }
});

test('transport rules: POST + JSON only, GET is off unless the playground is enabled', async () => {
  const off = await start();
  try {
    assert.equal((await fetch(`${off.base}/graphql`)).status, 405);
    const form = await fetch(`${off.base}/graphql`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{ viewer { id } }' });
    assert.equal(form.status, 415);
    const bad = await fetch(`${off.base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    assert.equal(bad.status, 400);
    const empty = await off.gql('');
    assert.equal(empty.status, 400);
    assert.equal(empty.body.errors[0].extensions.code, 'BAD_REQUEST');
  } finally {
    await off.app.close();
  }
  const on = await start({ gateway: { playground: true } });
  try {
    const page = await fetch(`${on.base}/graphql`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  } finally {
    await on.app.close();
  }
});

test('viewer comes from the bearer token; an unknown token is 401, no token is anonymous', async () => {
  const { app, gql } = await start();
  try {
    const me = await gql('{ viewer { id role capabilities groups } }', { token: TOKENS.reader });
    assert.equal(me.status, 200);
    assert.equal(me.body.data.viewer.id, 'reader');
    assert.deepEqual(me.body.data.viewer.capabilities, ['tables-read']);
    const wrong = await gql('{ viewer { id } }', { token: 'wrong-token-0123456789abcdef' });
    assert.equal(wrong.status, 401);
    const anon = await gql('{ viewer { id } }');
    assert.equal(anon.status, 200);
    assert.equal(anon.body.errors[0].extensions.code, 'UNAUTHENTICATED');
    assert.equal((await gql('{ capabilities { interface } sovereignty }')).body.errors, undefined);
  } finally {
    await app.close();
  }
});

test('tables over HTTP: access follows cap grants, rows round-trip through node(id)', async () => {
  const { app, gql } = await start();
  try {
    const tables = app.ctx.registry.resolve('tables/v1').tables;
    const t = await tables.createTable({ name: 'People', fields: [{ name: 'Name', type: 'text' }] });
    const list = await gql('{ tables { id name } }', { token: TOKENS.reader });
    assert.equal(list.body.data.tables[0].name, 'People');
    assert.equal((await gql('{ tables { id } }', { token: TOKENS.plain })).body.errors[0].extensions.code, 'FORBIDDEN');

    const m = 'mutation($t: ID!) { tablesCreateRow(table: $t, values: {Name: "Ada"}) { id values } }';
    const variables = { t: list.body.data.tables[0].id };
    assert.equal((await gql(m, { token: TOKENS.reader, variables })).body.errors[0].extensions.code, 'FORBIDDEN');
    const made = await gql(m, { token: TOKENS.editor, variables });
    assert.equal(made.body.errors, undefined);
    const rowId = made.body.data.tablesCreateRow.id;

    const node = await gql('query($i: ID!) { node(id: $i) { id ... on TablesRow { values } } }', { token: TOKENS.reader, variables: { i: rowId } });
    assert.deepEqual(node.body.data.node, { id: rowId, values: { Name: 'Ada' } });
    assert.equal((await gql('query($i: ID!) { node(id: $i) { id } }', { token: TOKENS.plain, variables: { i: rowId } })).body.errors[0].extensions.code, 'FORBIDDEN');
    assert.ok(t.id);
  } finally {
    await app.close();
  }
});

test('compute over HTTP: an ai grant is needed, set through the admin route, and shapes the result', async () => {
  const { app, base, gql } = await start();
  try {
    const submit = 'mutation { computeSubmitJob(input: { capability: "ai-captions", groupId: "g1", payloadRef: "r1" }) { status reason } }';
    assert.equal((await gql(submit, { token: TOKENS.reader })).body.errors[0].extensions.code, 'FORBIDDEN');
    const put = await fetch(`${base}/api/admin/ai-grants`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secrets.adminToken}` },
      body: JSON.stringify({ groupId: 'g1', capability: 'ai-captions', enabled: true }),
    });
    assert.equal(put.status, 200);
    const out = await gql(submit, { token: TOKENS.reader });
    assert.equal(out.body.data.computeSubmitJob.status, 'no_owned_capacity');
    const mine = await gql('{ computeMyGrants { groupId capability enabled } }', { token: TOKENS.reader });
    assert.deepEqual(mine.body.data.computeMyGrants.filter((g) => g.enabled), [{ groupId: 'g1', capability: 'ai-captions', enabled: true }]);
    assert.equal((await gql(submit, { token: TOKENS.plain })).body.errors[0].extensions.code, 'FORBIDDEN');
  } finally {
    await app.close();
  }
});

test('limits and introspection come from config.gateway', async () => {
  const { app, gql } = await start({ gateway: { introspection: false, limits: { maxDepth: 2 } } });
  try {
    const intro = await gql('{ __schema { types { name } } }');
    assert.match(intro.body.errors[0].message, /introspection/i);
    const deep = await gql('{ viewer { groups } }', { token: TOKENS.reader });
    assert.equal(deep.status, 200);
    const tooDeep = await gql('{ node(id: "x") { id ... on TablesTable { fields { name } } } }', { token: TOKENS.reader });
    assert.equal(tooDeep.status, 400);
    assert.equal(tooDeep.body.errors[0].extensions.code, 'QUERY_TOO_DEEP');
  } finally {
    await app.close();
  }
});

test('resolver failures are redacted on the wire', async () => {
  const boom = {
    interface: 'tables/v1',
    typeDefs: 'extend type Query { boom: String }',
    access: { 'Query.boom': 'authenticated' },
    resolvers: () => ({ Query: { boom: () => { throw new Error('upstream said: Authorization: Bearer top-secret-value'); } } }),
  };
  const logs = [];
  const { app, gql } = await start({ options: { pluginsDir: emptyPlugins(), schemaModules: [boom], logger: { error: (e) => logs.push(e) } } });
  try {
    const r = await gql('{ boom }', { token: TOKENS.reader });
    assert.match(r.body.errors[0].message, /^Internal error \(ref: /);
    assert.ok(!JSON.stringify(r.body).includes('top-secret-value'));
    assert.equal(logs.length, 1);
    assert.equal(logs[0].correlationId, r.body.errors[0].extensions.correlationId);
    assert.ok(!JSON.stringify(logs).includes('top-secret-value'));
  } finally {
    await app.close();
  }
});

// A test-only link between tables and compute, supplied the same way a plugin's graphql-links.mjs would be.
const link = {
  requires: ['tables/v1', 'ai-inference/v1'],
  typeDefs: 'extend type TablesTable { ownedNodesAvailable: Int! }',
  access: { 'TablesTable.ownedNodesAvailable': 'authenticated' },
  resolvers: ({ providers }) => ({
    TablesTable: {
      ownedNodesAvailable: () => Object.values(providers['ai-inference/v1'].inference.capacity()).length,
    },
  }),
};

test('a link module loads only when both of its interfaces are enabled', async () => {
  const both = await start({ options: { linkModules: [link] } });
  try {
    await both.app.ctx.registry.resolve('tables/v1').tables.createTable({ name: 'T', fields: [{ name: 'N', type: 'text' }] });
    const r = await both.gql('{ tables { ownedNodesAvailable } }', { token: TOKENS.reader });
    assert.equal(r.body.errors, undefined);
    assert.equal(r.body.data.tables[0].ownedNodesAvailable, 0);
  } finally {
    await both.app.close();
  }
  const one = await start({ enabled: ['tables-native'], options: { linkModules: [link] } });
  try {
    const r = await one.gql('{ tables { ownedNodesAvailable } }', { token: TOKENS.reader });
    assert.match(r.body.errors[0].message, /Cannot query field "ownedNodesAvailable"/);
  } finally {
    await one.app.close();
  }
});

test('a schema module that misses an access rule stops startup', async () => {
  const bad = {
    interface: 'tables/v1',
    typeDefs: 'extend type Query { open: String }',
    access: {},
    resolvers: () => ({ Query: { open: () => 'x' } }),
  };
  const app = createCommonsApp({
    config: { ...baseConfig, capabilityProviders: { 'tables/v1': 'tables-native' } },
    enabledPlugins: ['tables-native'], query: createMemoryQuery(), gateway: { pluginsDir: emptyPlugins(), schemaModules: [bad] },
  });
  await assert.rejects(app.start(0, '127.0.0.1'), /no access rule for Query.open/);
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Portal sign-in through the composed app: login -> cookies -> /api/auth/session and /graphql,
 * trusted-proxy forward-auth, CSRF double-submit, bearer JWT and static tokens, bad credentials.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommonsApp } from '../src/app.mjs';
import { loadAuthOptionsFromEnv, loadSecretsFromEnv } from '../src/server.mjs';
import { createAddressMatcher } from '../src/sessions.mjs';
import { signJwt } from '../../../modules/auth/jwt.mjs';
import { createInMemoryIdentityAdapter } from '../../../packages/core/src/identity.mjs';
import { createMemoryQuery } from '../../../plugins/tables/store.mjs';

const SECRET = 'session-secret-0123456789abcdef0123456789';
const PASSWORD = 'correct horse battery staple';
const STATIC = 'static-token-0123456789abcdef';
const config = {
  org: {
    name: 'Example Civic Network', shortName: 'Example', slug: 'example', domain: 'example.org',
    portalUrl: 'https://portal.example.org', cloudUrl: 'https://cloud.example.org',
  },
  policy: { roleGroups: { admins: 'org-admins', members: 'org-members' }, siloPrefix: 'proj-', capabilityPrefix: 'cap-', superAdmins: [] },
  capabilityProviders: { 'tables/v1': 'tables-native' },
};

function identity() {
  const id = createInMemoryIdentityAdapter();
  id.provisionUser({ username: 'reader', email: 'reader@example.org', groups: ['org-members', 'cap-tables-read'], password: PASSWORD });
  id.provisionUser({ username: 'editor', email: 'editor@example.org', groups: ['org-members', 'cap-tables-read', 'cap-tables-edit'], password: PASSWORD });
  id.provisionUser({ username: 'plain', email: 'plain@example.org', groups: ['org-members'], password: PASSWORD });
  id.provisionUser({ username: 'boss', email: 'boss@example.org', groups: ['org-admins'], password: PASSWORD });
  return id;
}

async function start({ trustedProxy } = {}) {
  const app = createCommonsApp({
    config,
    enabledPlugins: ['tables-native'],
    query: createMemoryQuery(),
    identity: identity(),
    secrets: { sessionSecret: SECRET, viewerTokens: { editor: STATIC }, adminToken: 'admin-token-0123456789abcdef' },
    auth: { cookie: { secure: false }, trustedProxy },
  });
  const server = await app.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${server.address().port}`;
  const gql = async (query, { headers = {}, variables } = {}) => {
    const res = await fetch(`${base}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ query, variables }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, base, gql };
}

async function login(base, email = 'reader@example.org', password = PASSWORD) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const jar = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    jar[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return { res, jar, body: res.status === 200 ? await res.json() : null };
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

test('login sets the three cookies and /api/auth/session reads the sid cookie', async () => {
  const { app, base } = await start();
  try {
    const { res, jar } = await login(base);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(jar).sort(), ['example.csrf', 'example.refresh', 'example.sid']);
    const anon = await fetch(`${base}/api/auth/session`);
    assert.equal(anon.status, 401);
    const me = await fetch(`${base}/api/auth/session`, { headers: { cookie: cookieHeader(jar) } });
    assert.equal(me.status, 200);
    const body = await me.json();
    assert.equal(body.authenticated, true);
    assert.equal(body.user.username, 'reader');
    assert.deepEqual(body.user.groups, ['org-members', 'cap-tables-read']);
    assert.equal((await login(base, 'reader@example.org', 'wrong')).res.status, 401);
    // Logout revokes the refresh token it was given.
    const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: cookieHeader(jar) } });
    assert.equal(out.status, 200);
    const again = await fetch(`${base}/api/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: jar['example.refresh'] }) });
    assert.equal(again.status, 401);
  } finally {
    await app.close();
  }
});

test('/graphql resolves the viewer from the sid cookie and honours grants', async () => {
  const { app, base, gql } = await start();
  try {
    const tables = app.ctx.registry.resolve('tables/v1').tables;
    await tables.createTable({ name: 'People', fields: [{ name: 'Name', type: 'text' }] });
    const reader = (await login(base, 'reader@example.org')).jar;
    const plain = (await login(base, 'plain@example.org')).jar;
    // Queries are not state-changing: the cookie alone is enough.
    const asReader = await gql('{ viewer { id groups } tables { name } }', { headers: { cookie: cookieHeader(reader) } });
    assert.equal(asReader.body.errors, undefined);
    assert.equal(asReader.body.data.viewer.id, 'reader');
    assert.equal(asReader.body.data.tables[0].name, 'People');
    const asPlain = await gql('{ tables { name } }', { headers: { cookie: cookieHeader(plain) } });
    assert.equal(asPlain.body.errors[0].extensions.code, 'FORBIDDEN');
  } finally {
    await app.close();
  }
});

test('cookie-authenticated mutations need the X-CSRF-Token double-submit header', async () => {
  const { app, base, gql } = await start();
  try {
    const tables = app.ctx.registry.resolve('tables/v1').tables;
    await tables.createTable({ name: 'People', fields: [{ name: 'Name', type: 'text' }] });
    const jar = (await login(base, 'editor@example.org')).jar;
    const listed = await gql('{ tables { id } }', { headers: { cookie: cookieHeader(jar) } });
    const m = 'mutation($t: ID!) { tablesCreateRow(table: $t, values: {Name: "Ada"}) { id } }';
    const variables = { t: listed.body.data.tables[0].id };
    const none = await gql(m, { variables, headers: { cookie: cookieHeader(jar) } });
    assert.equal(none.status, 403);
    assert.equal(none.body.errors[0].extensions.code, 'CSRF');
    const wrong = await gql(m, { variables, headers: { cookie: cookieHeader(jar), 'x-csrf-token': 'nope' } });
    assert.equal(wrong.status, 403);
    const crossSite = await gql(m, { variables, headers: { cookie: cookieHeader(jar), 'x-csrf-token': jar['example.csrf'], 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.status, 403);
    const ok = await gql(m, { variables, headers: { cookie: cookieHeader(jar), 'x-csrf-token': jar['example.csrf'] } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.errors, undefined);
  } finally {
    await app.close();
  }
});

test('no CORS headers are sent, so credentialed cross-origin calls are not allowed', async () => {
  const { app, base } = await start();
  try {
    const jar = (await login(base)).jar;
    const pre = await fetch(`${base}/graphql`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
    const res = await fetch(`${base}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: cookieHeader(jar) },
      body: JSON.stringify({ query: '{ viewer { id } }' }),
    });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
    const form = await fetch(`${base}/graphql`, { method: 'POST', headers: { 'content-type': 'text/plain', cookie: cookieHeader(jar) }, body: '{}' });
    assert.equal(form.status, 415);
  } finally {
    await app.close();
  }
});

test('Remote-User headers are ignored unless the socket is a configured trusted proxy', async () => {
  const forged = { 'remote-user': 'boss', 'remote-email': 'boss@example.org', 'remote-groups': 'org-admins,org-members' };
  for (const trustedProxy of [undefined, { enabled: false, addresses: ['127.0.0.1'] }, { enabled: true, addresses: ['192.0.2.9'] }]) {
    const { app, base, gql } = await start({ trustedProxy });
    try {
      const anon = await gql('{ viewer { id } }', { headers: forged });
      assert.equal(anon.body.errors[0].extensions.code, 'UNAUTHENTICATED');
      assert.equal((await fetch(`${base}/api/auth/session`, { headers: forged })).status, 401);
      assert.equal((await fetch(`${base}/api/webmail/inbox`, { headers: forged })).status, 401);
    } finally {
      await app.close();
    }
  }
});

test('a trusted proxy may assert the viewer with forward-auth headers', async () => {
  const { app, base, gql } = await start({ trustedProxy: { enabled: true, addresses: ['127.0.0.1', '::1'] } });
  try {
    const headers = { 'remote-user': 'reader', 'remote-email': 'reader@example.org', 'remote-groups': 'org-members,cap-tables-read', 'remote-name': 'Reader R' };
    const me = await gql('{ viewer { id displayName groups } }', { headers });
    assert.deepEqual(me.body.data.viewer, { id: 'reader', displayName: 'Reader R', groups: ['org-members', 'cap-tables-read'] });
    const session = await (await fetch(`${base}/api/auth/session`, { headers })).json();
    assert.equal(session.authenticated, true);
    assert.equal(session.user.username, 'reader');
    assert.equal((await fetch(`${base}/api/auth/session`, { headers: { 'remote-user': 'reader' } })).status, 401);
  } finally {
    await app.close();
  }
});

test('bearer: an access JWT and a static token both work; expired and garbage tokens are 401', async () => {
  const { app, base, gql } = await start();
  try {
    const { body } = await login(base, 'reader@example.org');
    const jwt = await gql('{ viewer { id } }', { headers: { authorization: `Bearer ${body.accessToken}` } });
    assert.equal(jwt.body.data.viewer.id, 'reader');
    const stat = await gql('{ viewer { id } }', { headers: { authorization: `Bearer ${STATIC}` } });
    assert.equal(stat.body.data.viewer.id, 'editor');

    const claims = { sub: 'usr_reader', username: 'reader', groups: ['org-members'], typ: 'access' };
    const expired = signJwt(claims, SECRET, { expiresInSec: -60 });
    const wrongKey = signJwt(claims, 'another-secret-0123456789abcdef0123456789', { expiresInSec: 60 });
    const refreshTyped = signJwt({ ...claims, typ: 'refresh' }, SECRET, { expiresInSec: 60 });
    for (const bad of [expired, wrongKey, refreshTyped, 'garbage', 'a.b.c']) {
      const r = await gql('{ viewer { id } }', { headers: { authorization: `Bearer ${bad}` } });
      assert.equal(r.status, 401, bad.slice(0, 12));
      const c = await gql('{ viewer { id } }', { headers: { cookie: `example.sid=${bad}` } });
      assert.equal(c.status, 401, `cookie ${bad.slice(0, 12)}`);
    }
    const both = await gql('{ viewer { id } }', { headers: { cookie: `example.sid=${expired}`, authorization: `Bearer ${STATIC}` } });
    assert.equal(both.body.data.viewer.id, 'editor');
    await app.ctx.registry.resolve('tables/v1').tables.createTable({ name: 'T', fields: [{ name: 'Name', type: 'text' }] });
    const listed = await gql('{ tables { id } }', { headers: { authorization: `Bearer ${STATIC}` } });
    const made = await gql('mutation($t: ID!) { tablesCreateRow(table: $t, values: {Name: "x"}) { id } }', { variables: { t: listed.body.data.tables[0].id }, headers: { authorization: `Bearer ${STATIC}` } });
    assert.equal(made.body.errors, undefined);
  } finally {
    await app.close();
  }
});

test('webmail and listserv routes are admin-only; forum status needs a session', async () => {
  const { app, base } = await start();
  try {
    assert.equal((await fetch(`${base}/api/webmail/inbox`)).status, 401);
    const member = (await login(base, 'reader@example.org')).jar;
    assert.equal((await fetch(`${base}/api/webmail/inbox`, { headers: { cookie: cookieHeader(member) } })).status, 403);
    const admin = (await login(base, 'boss@example.org')).jar;
    assert.equal((await fetch(`${base}/api/webmail/inbox`, { headers: { cookie: cookieHeader(admin) } })).status, 200);
    assert.equal((await fetch(`${base}/api/webmail/inbox`, { headers: { authorization: 'Bearer admin-token-0123456789abcdef' } })).status, 200);
    const post = (headers) => fetch(`${base}/api/listserv/fanout`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await post({ cookie: cookieHeader(admin) })).status, 403, 'cookie POST without CSRF header');
    assert.equal((await post({ cookie: cookieHeader(admin), 'x-csrf-token': admin['example.csrf'] })).status, 400, 'passes the gate, fails validation');
    assert.equal((await fetch(`${base}/api/plugins/forum/status`)).status, 401);
  } finally {
    await app.close();
  }
});

test('without a session secret there is no sign-in, but static bearer tokens still work', async () => {
  const app = createCommonsApp({
    config, enabledPlugins: ['tables-native'], query: createMemoryQuery(), identity: identity(),
    secrets: { viewerTokens: { editor: STATIC } },
  });
  const server = await app.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
    const r = await fetch(`${base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${STATIC}` }, body: JSON.stringify({ query: '{ viewer { id } }' }) });
    assert.equal((await r.json()).data.viewer.id, 'editor');
  } finally {
    await app.close();
  }
  assert.throws(() => createCommonsApp({ config, enabledPlugins: [], secrets: { sessionSecret: 'short' } }), /32 characters/);
});

test('env loading: session secret, viewer tokens, trusted proxy settings', async () => {
  const s = await loadSecretsFromEnv({ COMMONS_SESSION_SECRET: SECRET, COMMONS_VIEWER_TOKENS: '{"editor":"0123456789abcdef"}' });
  assert.equal(s.sessionSecret, SECRET);
  assert.deepEqual(s.viewerTokens, { editor: '0123456789abcdef' });
  await assert.rejects(() => loadSecretsFromEnv({ COMMONS_VIEWER_TOKENS: '{"a":"short"}' }), /16\+ characters/);
  await assert.rejects(() => loadSecretsFromEnv({ COMMONS_SESSION_SECRET: 'short' }), /32 characters/);
  assert.deepEqual(loadAuthOptionsFromEnv({}).trustedProxy, { enabled: false, addresses: [] });
  const on = loadAuthOptionsFromEnv({ COMMONS_TRUST_FORWARD_AUTH: 'true', COMMONS_TRUSTED_PROXIES: '127.0.0.1, 198.51.100.0/24', COMMONS_COOKIE_SECURE: 'false', COMMONS_COOKIE_DOMAIN: 'example.org' });
  assert.deepEqual(on, { cookie: { domain: 'example.org', secure: false }, trustedProxy: { enabled: true, addresses: ['127.0.0.1', '198.51.100.0/24'] } });
  assert.throws(() => loadAuthOptionsFromEnv({ COMMONS_TRUST_FORWARD_AUTH: 'true' }), /TRUSTED_PROXIES/);
});

test('address matcher handles IPv4-mapped IPv6, CIDR and exact entries', () => {
  const match = createAddressMatcher(['127.0.0.1', '::1', '198.51.100.0/24']);
  assert.ok(match('127.0.0.1') && match('::ffff:127.0.0.1') && match('::1') && match('198.51.100.9'));
  assert.ok(!match('198.51.101.1') && !match('203.0.113.1') && !match(undefined));
  assert.throws(() => createAddressMatcher(['300.1.1.1/8']), /invalid trusted proxy/);
});

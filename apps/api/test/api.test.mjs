/**
 * Live HTTP integration tests for the Commons API composition.
 * @license AGPL-3.0-or-later
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommonsApp } from '../src/app.mjs';

function makeConfig() {
  return {
    org: {
      name: 'Example Civic Network',
      shortName: 'Example',
      slug: 'example',
      domain: 'example.org',
      portalUrl: 'https://portal.example.org',
      cloudUrl: 'https://cloud.example.org',
      contactEmail: 'secret-contact@example.org',
    },
    policy: {
      roleGroups: { admins: 'org-admins', members: 'org-members' },
      siloPrefix: 'proj-',
      capabilityPrefix: 'cap-',
      superAdmins: ['admin@example.org'],
    },
    databasePassword: 'super-secret-password',
    smtpPassword: 'another-secret',
    plugins: {
      nocodb: { baseUrl: 'https://nocodb.example.org', apiToken: 'test-token' },
      nextcloud: { baseUrl: 'https://cloud.example.org', adminPassword: 'secret' },
      mail: { domain: 'example.org' },
    },
  };
}

const ADMIN_ACTOR = Object.freeze({
  id: 'admin-1',
  username: 'admin',
  email: 'admin@example.org',
  displayName: 'Example Admin',
  role: 'admin',
  groups: ['org-admins', 'org-members'],
  isAdmin: true,
});

async function startApp(options) {
  const app = createCommonsApp(options);
  const server = await app.start(0, '127.0.0.1');
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { app, server, baseUrl };
}

async function requestJson(baseUrl, path, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${path}`, init);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, headers: response.headers, data, text };
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  for (const key of ['members', 'results', 'items', 'blocks', 'applications', 'data']) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function unknownPluginFactory() {
  return {
    id: 'mail',
    contractVersion: 1,
    capabilities: ['mail.reply'],
    async onUserProvisioned() {},
    async reconcile() {
      return { status: 'unknown', inSync: false, items: [] };
    },
    async repair() {
      return { pluginId: 'mail', repaired: [], failed: [] };
    },
    async health() {
      return {
        status: 'unknown',
        probes: [{ name: 'smtp', status: 'unknown' }],
      };
    },
    versionPins: {},
  };
}

function stoppedPluginFactory() {
  return {
    id: 'mail',
    contractVersion: 1,
    capabilities: ['mail.reply'],
    async onUserProvisioned() {},
    async reconcile() {
      return { status: 'down', inSync: false, items: [] };
    },
    async repair() {
      return { pluginId: 'mail', repaired: [], failed: [] };
    },
    async health() {
      return {
        status: 'down',
        probes: [{ name: 'smtp', status: 'down', message: 'provider stopped' }],
      };
    },
    versionPins: {},
  };
}

test('public config exposes only allowlisted org keys and enabled plugin ids', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: ['nocodb'],
  });
  try {
    const res = await requestJson(baseUrl, '/api/config/public');
    assert.equal(res.status, 200);
    assert.equal(res.data.org.name, 'Example Civic Network');
    assert.equal(res.data.org.shortName, 'Example');
    assert.equal(res.data.org.slug, 'example');
    assert.equal(res.data.org.domain, 'example.org');
    assert.equal(res.data.org.portalUrl, 'https://portal.example.org');
    assert.equal(res.data.org.cloudUrl, 'https://cloud.example.org');
    assert.deepEqual([...res.data.plugins].sort(), ['nocodb']);
    assert.equal(res.data.org.contactEmail, undefined);
    assert.equal(res.data.databasePassword, undefined);
    assert.equal(res.data.smtpPassword, undefined);
    assert.ok(!res.text.includes('super-secret-password'));
    assert.ok(!res.text.includes('another-secret'));
    assert.ok(!res.text.includes('secret-contact@example.org'));
    assert.ok(!res.text.includes('apiToken'));
  } finally {
    await app.close();
  }
});

test('membership apply -> approve -> directory search over live HTTP', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: [],
  });
  try {
    const applyRes = await requestJson(baseUrl, '/api/membership/apply', {
      method: 'POST',
      body: {
        username: 'newmember',
        email: 'newmember@example.org',
        displayName: 'New Member',
        reason: 'I would like to join the network.',
        groups: ['org-members'],
      },
    });
    assert.ok(applyRes.status === 200 || applyRes.status === 201, `apply status ${applyRes.status}: ${applyRes.text}`);
    const application = applyRes.data?.application ?? applyRes.data;
    const applicationId = application?.id ?? applyRes.data?.id;
    assert.ok(applicationId, `expected application id in ${applyRes.text}`);

    const approveRes = await requestJson(baseUrl, '/api/membership/approve', {
      method: 'POST',
      body: { id: applicationId, actor: ADMIN_ACTOR },
    });
    assert.ok(approveRes.status === 200 || approveRes.status === 201, `approve status ${approveRes.status}: ${approveRes.text}`);

    const search = app.ctx.directory.search({ query: 'newmember', silo: undefined });
    const results = await Promise.resolve(search);
    const list = asArray(results);
    assert.ok(
      list.length >= 1 || (results && typeof results === 'object' && Object.keys(results).length > 0),
      `directory search returned ${JSON.stringify(results)}`,
    );
    const serialized = JSON.stringify(results);
    assert.ok(serialized.includes('newmember'), `directory search should include member: ${serialized}`);

    const membersRes = await requestJson(baseUrl, '/api/members');
    assert.equal(membersRes.status, 200);
    const members = asArray(membersRes.data);
    assert.ok(members.length >= 1, `expected members list, got ${membersRes.text}`);
    assert.ok(membersRes.text.includes('newmember'), `expected provisioned member: ${membersRes.text}`);
  } finally {
    await app.close();
  }
});

test('CMS draft -> publish over live HTTP and revisions retained', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: [],
  });
  try {
    const draftRes = await requestJson(baseUrl, '/api/cms/blocks/home/draft', {
      method: 'PUT',
      body: { html: '<h1>Welcome to Commons</h1>', actor: ADMIN_ACTOR },
    });
    assert.equal(draftRes.status, 200, `draft status: ${draftRes.text}`);

    const publishRes = await requestJson(baseUrl, '/api/cms/blocks/home/publish', {
      method: 'POST',
      body: { actor: ADMIN_ACTOR },
    });
    assert.ok(publishRes.status === 200 || publishRes.status === 201, `publish status ${publishRes.status}: ${publishRes.text}`);

    const blocksRes = await requestJson(baseUrl, '/api/cms/blocks');
    assert.equal(blocksRes.status, 200, `blocks status: ${blocksRes.text}`);
    const blocks = asArray(blocksRes.data);
    assert.ok(blocks.length >= 1, `expected blocks, got ${blocksRes.text}`);
    assert.ok(blocksRes.text.includes('home'), `expected home block: ${blocksRes.text}`);
    assert.ok(blocksRes.text.includes('Welcome to Commons'), `expected published html: ${blocksRes.text}`);

    const revisions = await Promise.resolve(app.ctx.cms.revisions('home'));
    assert.ok(Array.isArray(revisions) ? revisions.length >= 1 : Object.keys(revisions ?? {}).length >= 1);
  } finally {
    await app.close();
  }
});

test('disabled plugin status returns 404 while enabled plugin status returns 200', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: ['nocodb'],
  });
  try {
    const disabled = await requestJson(baseUrl, '/api/plugins/nextcloud/status');
    assert.equal(disabled.status, 404, disabled.text);
    assert.equal(disabled.data.error, 'plugin_not_enabled');

    const enabled = await requestJson(baseUrl, '/api/plugins/nocodb/status');
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.data.id, 'nocodb');
    assert.equal(enabled.data.enabled, true);
  } finally {
    await app.close();
  }
});

test('unknown provider health never reports ok on /api/healthz', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: ['mail'],
    plugins: [unknownPluginFactory()],
  });
  try {
    const res = await requestJson(baseUrl, '/api/healthz');
    assert.equal(res.status, 503, `expected 503 for unknown health, got ${res.status}: ${res.text}`);
    assert.notEqual(res.data.status, 'ok');
    assert.equal(res.data.status, 'unknown');
  } finally {
    await app.close();
  }
});

test('stopped provider health reports 503 and down on /api/healthz', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: ['mail'],
    plugins: [stoppedPluginFactory()],
  });
  try {
    const res = await requestJson(baseUrl, '/api/healthz');
    assert.equal(res.status, 503, `expected 503 for stopped provider, got ${res.status}: ${res.text}`);
    assert.ok(res.data.status === 'down' || res.data.status === 'degraded');
    assert.notEqual(res.data.status, 'ok');
  } finally {
    await app.close();
  }
});

test('/api/metrics exports Prometheus text metrics', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: [],
  });
  try {
    const response = await fetch(`${baseUrl}/api/metrics`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/plain/);
    assert.match(text, /^[a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^}]*\})? \S+/m, `expected Prometheus sample in:\n${text}`);
    assert.ok(text.endsWith('\n'));
  } finally {
    await app.close();
  }
});

test('ops summary and reconcile endpoints respond over HTTP', async () => {
  const { app, baseUrl } = await startApp({
    config: makeConfig(),
    enabledPlugins: ['nocodb'],
  });
  try {
    const summary = await requestJson(baseUrl, '/api/ops/summary');
    assert.equal(summary.status, 200, summary.text);
    assert.ok(summary.data && typeof summary.data === 'object');

    const reconcile = await requestJson(baseUrl, '/api/ops/reconcile');
    assert.equal(reconcile.status, 200, reconcile.text);
    assert.ok(reconcile.data !== undefined);
  } finally {
    await app.close();
  }
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Composition test: native tables provider, compute plugin with one member node reached over the
 * real /node/ HTTP routes, an owned-only ai-captions grant, usage ledger and sovereignty report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommonsApp } from '../src/app.mjs';
import { createMemoryQuery } from '../../../plugins/tables/store.mjs';

const config = {
  org: {
    name: 'Example Civic Network', shortName: 'Example', slug: 'example', domain: 'example.org',
    portalUrl: 'https://portal.example.org', cloudUrl: 'https://cloud.example.org',
  },
  policy: { roleGroups: { admins: 'org-admins', members: 'org-members' }, siloPrefix: 'proj-', capabilityPrefix: 'cap-', superAdmins: [] },
  capabilityProviders: { 'tables/v1': 'tables-native', 'ai-inference/v1': 'compute' },
  compute: { requiredCapabilities: ['ai-captions'] },
};
const NODE_TOKEN = 'node-token-0123456789abcdef';
const ADMIN_TOKEN = 'admin-token-0123456789abcdef';
const SERVICE_TOKEN = 'service-token-0123456789abcdef';
const secrets = { adminToken: ADMIN_TOKEN, computeServiceToken: SERVICE_TOKEN, nodeTokens: { 'node-a': NODE_TOKEN } };

async function start() {
  const app = createCommonsApp({
    config, enabledPlugins: ['tables-native', 'compute'], query: createMemoryQuery(), secrets,
  });
  const server = await app.start(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${server.address().port}` };
}

const call = (base, path, { token, method = 'POST', body, headers = {} } = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test('grant, member node, job, usage, sovereignty share, then node removal', async () => {
  const { app, base } = await start();
  try {
    // Native tables provider is selected and usable through the registry.
    const tables = app.ctx.registry.resolve('tables/v1');
    assert.equal(tables.id, 'tables-native');
    const created = await tables.tables.createTable({ name: 'Members', fields: [{ name: 'Name', type: 'text' }] });
    assert.ok(created.id);

    // Admin grants ai-captions to a group, owned-only. Without the admin token: refused.
    const grantBody = { groupId: 'g-captions', capability: 'ai-captions', enabled: true, hardwarePolicy: 'owned-only' };
    assert.equal((await call(base, '/api/admin/ai-grants', { method: 'PUT', body: grantBody })).status, 401);
    assert.equal((await call(base, '/api/admin/ai-grants', { method: 'PUT', token: NODE_TOKEN, body: grantBody })).status, 401);
    const put = await call(base, '/api/admin/ai-grants', {
      method: 'PUT', token: ADMIN_TOKEN, body: grantBody, headers: { 'x-commons-actor': 'admin-1' },
    });
    assert.equal(put.status, 200);
    const audit = await (await call(base, '/api/admin/ai-grants/audit', { method: 'GET', token: ADMIN_TOKEN })).json();
    assert.equal(audit.entries.length, 1);
    assert.equal(audit.entries[0].actorId, 'admin-1');

    // Node routes: no token, wrong token, or a token for another node are refused.
    const registration = {
      nodeId: 'node-a', hardwareOwner: 'member',
      capabilities: [{ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', endpoint: 'ws://127.0.0.1:2701' }],
    };
    assert.equal((await call(base, '/node/register', { body: { registration } })).status, 401);
    assert.equal((await call(base, '/node/register', { token: 'wrong-token-0123456789', body: { registration } })).status, 401);
    const reg = await call(base, '/node/register', { token: NODE_TOKEN, body: { registration } });
    assert.equal(reg.status, 200);
    const { leaseId } = await reg.json();
    assert.ok(leaseId);
    assert.equal(
      (await call(base, '/node/heartbeat', { token: NODE_TOKEN, body: { nodeId: 'node-b', leaseId } })).status,
      403,
    );

    // The node answers whatever it is polled for.
    let stopWorker = false;
    const worker = (async () => {
      while (!stopWorker) {
        const r = await call(base, '/node/poll', { token: NODE_TOKEN, body: { nodeId: 'node-a', leaseId, waitMs: 200 } });
        if (r.status !== 200) return;
        const { message } = await r.json();
        if (message?.type === 'job') {
          await call(base, '/node/result', {
            token: NODE_TOKEN,
            body: { nodeId: 'node-a', leaseId, jobId: message.jobId, ok: true, result: { text: 'ok' } },
          });
        }
      }
    })();

    const compute = app.ctx.pluginMap.get('compute');
    const done = await compute.inference.submit({ capability: 'ai-captions', groupId: 'g-captions', payloadRef: 'opaque-ref' });
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(done.hardwareOwner, 'member');

    const events = app.ctx.usageLedger.events();
    assert.equal(events.length, 1);
    assert.equal(events[0].capability, 'ai-captions');
    assert.equal(events[0].hardwareOwner, 'member');
    assert.ok(!JSON.stringify(events).includes('opaque-ref'));

    const report = await (await fetch(`${base}/api/sovereignty`)).json();
    const captions = report.capabilities.find((c) => c.capability === 'ai-captions');
    assert.equal(captions.share.member, 1);
    const provider = report.providers.find((p) => p.id === 'compute');
    assert.equal(provider.runsOn, 'member-hardware');
    assert.ok(report.providers.some((p) => p.id === 'tables-native'));

    const healthy = await (await fetch(`${base}/api/plugins/compute/status`)).json();
    assert.equal(healthy.status, 'ok');

    // Group without a grant is denied, and nothing is recorded for it.
    const denied = await compute.inference.submit({ capability: 'ai-captions', groupId: 'g-none', payloadRef: 'x' });
    assert.equal(denied.status, 'denied');
    assert.equal(app.ctx.usageLedger.events().length, 1);

    // Remove the node.
    stopWorker = true;
    assert.equal((await call(base, '/node/deregister', { token: NODE_TOKEN, body: { nodeId: 'node-a', leaseId } })).status, 200);
    await worker;

    const refused = await compute.inference.submit({ capability: 'ai-captions', groupId: 'g-captions', payloadRef: 'y' });
    assert.equal(refused.status, 'no-owned-capacity', JSON.stringify(refused));
    assert.equal(app.ctx.usageLedger.events().length, 1, 'a refusal runs nothing and records nothing');

    const after = await (await fetch(`${base}/api/plugins/compute/status`)).json();
    assert.notEqual(after.status, 'ok');
    const healthz = await fetch(`${base}/api/healthz`);
    assert.equal(healthz.status, 503);
    const hz = await healthz.json();
    assert.ok(hz.probes.some((p) => p.name.startsWith('registry:interface:ai-inference/v1') && p.status !== 'ok'));
  } finally {
    await app.close();
  }
});

test('service routes fail closed without a token and accept only the service token', async () => {
  const { app, base } = await start();
  try {
    const body = { capability: 'ai-captions', groupId: 'g1' };
    assert.equal((await call(base, '/api/compute/lookup', { body })).status, 401);
    assert.equal((await call(base, '/api/compute/lookup', { token: NODE_TOKEN, body })).status, 401);
    assert.equal((await call(base, '/api/compute/lookup', { token: SERVICE_TOKEN, body })).status, 200);
  } finally {
    await app.close();
  }
  const bare = createCommonsApp({ config, enabledPlugins: ['tables-native', 'compute'], query: createMemoryQuery() });
  const server = await bare.start(0, '127.0.0.1');
  try {
    const b = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await call(b, '/api/compute/lookup', { token: SERVICE_TOKEN, body: {} })).status, 503);
    assert.equal((await call(b, '/node/poll', { token: NODE_TOKEN, body: {} })).status, 401);
    assert.equal((await call(b, '/api/admin/ai-grants', { method: 'GET', token: ADMIN_TOKEN })).status, 503);
  } finally {
    await bare.close();
  }
});

test('a capabilityProviders entry naming an absent provider fails at startup', () => {
  assert.throws(
    () => createCommonsApp({ config: { ...config, capabilityProviders: { 'tables/v1': 'nocodb' } }, enabledPlugins: ['tables-native'], query: createMemoryQuery() }),
    /does not provide tables\/v1/,
  );
  assert.throws(
    () => createCommonsApp({ config: { ...config, capabilityProviders: { 'bad key': 'x' } }, enabledPlugins: [] }),
    /invalid capabilityProviders/,
  );
});

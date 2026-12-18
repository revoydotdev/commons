/**
 * Sovereignty route, metrics and ops summary over live HTTP.
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommonsApp } from '../src/app.mjs';
import { createUsageLedger } from '../../../packages/core/src/sovereignty.mjs';

const NOW = Date.parse('2027-01-02T00:00:00.000Z');
const config = {
  org: {
    name: 'Example Civic Network', shortName: 'Example', slug: 'example', domain: 'example.org',
    portalUrl: 'https://portal.example.org', cloudUrl: 'https://cloud.example.org',
    contactEmail: 'secret-contact@example.org',
  },
  policy: { roleGroups: { admins: 'org-admins', members: 'org-members' }, siloPrefix: 'proj-', capabilityPrefix: 'cap-', superAdmins: [] },
  plugins: {},
};
const manifests = [{
  id: 'asr', contractVersion: 2,
  provides: [{ interface: 'asr/v1', kind: 'hosted' }],
  sovereignty: {
    runsOn: 'mixed', exitPath: 'run pool only',
    externalServices: [{ name: 'OpenRouter', purpose: 'ASR fallback', dataShared: ['audio'], optional: true, defaultEnabled: false, exitPath: 'disable fallback' }],
  },
}];

async function start(usageLedger) {
  const app = createCommonsApp({
    config, enabledPlugins: [], plugins: [], usageLedger, manifests,
    sovereignty: { window: { hours: 24 }, clock: () => NOW },
  });
  const server = await app.start(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${server.address().port}` };
}

function ledgerWith(events) {
  const ledger = createUsageLedger({ clock: () => NOW });
  for (const e of events) ledger.record(e);
  return ledger;
}
const event = (over = {}) => ({
  type: 'inference', capability: 'ai-captions', model: 'parakeet-tdt-0.6b', providerId: 'compute-pool',
  nodeId: 'node-1', hardwareOwner: 'member', startedAt: new Date(NOW - 3600000).toISOString(),
  durationMs: 1000, ok: true, ...over,
});

test('GET /api/sovereignty reports shares and the dependency map', async () => {
  const { app, base } = await start(ledgerWith([event(), event({ hardwareOwner: 'third-party' })]));
  try {
    const res = await fetch(`${base}/api/sovereignty`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.capabilities[0].share.member, 0.5);
    assert.equal(body.capabilities[0].share['third-party'], 0.5);
    assert.equal(body.dependencies[0].name, 'OpenRouter');
    assert.equal(body.dependencies[0].exitPath, 'disable fallback');
    assert.ok(!JSON.stringify(body).includes('node-1'), 'no node or member data in the public report');
  } finally {
    await app.close();
  }
});

test('no usage reports unknown status, not ok', async () => {
  const { app, base } = await start(createUsageLedger({ clock: () => NOW }));
  try {
    const body = await (await fetch(`${base}/api/sovereignty`)).json();
    assert.equal(body.status, 'unknown');
    assert.equal(body.overall.ownedShare, null);
  } finally {
    await app.close();
  }
});

test('only GET is allowed', async () => {
  const { app, base } = await start(createUsageLedger({ clock: () => NOW }));
  try {
    const res = await fetch(`${base}/api/sovereignty`, { method: 'POST' });
    assert.equal(res.status, 405);
  } finally {
    await app.close();
  }
});

test('metrics expose inference share and external dependency counts', async () => {
  const { app, base } = await start(ledgerWith([event()]));
  try {
    const text = await (await fetch(`${base}/api/metrics`)).text();
    assert.match(text, /commons_sovereignty_inference_share\{capability="ai-captions",owner="member"\} 1/);
    assert.match(text, /commons_sovereignty_inference_share\{capability="ai-captions",owner="unknown"\} 0/);
    assert.match(text, /commons_sovereignty_external_dependencies\{optional="true"\} 1/);
    assert.match(text, /commons_sovereignty_external_dependencies\{optional="false"\} 0/);
    assert.match(text, /commons_health_status/);
  } finally {
    await app.close();
  }
});

test('ops summary includes the sovereignty summary', async () => {
  const { app, base } = await start(ledgerWith([event()]));
  try {
    const body = await (await fetch(`${base}/api/ops/summary`)).json();
    assert.equal(body.sovereignty.status, 'ok');
    assert.equal(body.sovereignty.externalDependencies, 1);
    assert.equal(body.sovereignty.ownedShare, 1);
  } finally {
    await app.close();
  }
});

test('ledger on the app context rejects events with member fields', async () => {
  const { app } = await start(undefined);
  try {
    assert.throws(() => app.ctx.usageLedger.record(event({ memberId: 'm-1' })), /unexpected fields/);
  } finally {
    await app.close();
  }
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
import test from 'node:test';
import assert from 'node:assert/strict';
import { createComputePlugin } from './plugin.mjs';
import { createPool } from './pool.mjs';
import { createPollTransport } from './transport.mjs';
import { createNodeRpc } from './rpc.mjs';
import { inAvailabilityWindow } from './registry.mjs';
import { registerConformance } from './conformance.mjs';
import { INTERFACE_ID } from './interface.mjs';

const T0 = Date.parse('2027-01-04T12:00:00.000Z'); // a Monday
const CRED = 'enroll-secret';

function harness(over = {}) {
  let now = T0;
  const usage = [];
  const grants = new Map();
  const workers = new Map();
  const dispatched = [];
  const hostedCalls = [];
  const transport = {
    async dispatch({ node, job }) {
      dispatched.push({ nodeId: node.nodeId, job });
      const w = workers.get(node.nodeId);
      return w ? w(job) : { ok: false, error: 'no-worker' };
    },
    hint({ node, message }) { dispatched.push({ hint: true, nodeId: node.nodeId, message }); },
    cancel() {},
  };
  const config = {
    clock: () => now,
    usageSink: { record: (e) => usage.push(e) },
    grants: { check: ({ groupId, capability }) => grants.get(`${groupId}|${capability}`) || null },
    transport,
    enrollmentTokens: [CRED],
    leaseSec: 30,
    jobTimeoutMs: 1000,
    ...over,
  };
  const plugin = createComputePlugin(config);
  const pool = plugin.inference;
  return {
    plugin, pool, usage, dispatched, workers, hostedCalls,
    config,
    advance: (ms) => { now += ms; },
    setGrant: (g, c, p) => (p ? grants.set(`${g}|${c}`, { enabled: true, hardwarePolicy: p }) : grants.delete(`${g}|${c}`)),
    attachWorker: (id, fn) => workers.set(id, fn),
    enrollmentCredential: CRED,
    health: () => plugin.health(),
  };
}

const reg = (id, owner = 'member', over = {}) => ({
  nodeId: id, hardwareOwner: owner,
  capabilities: [{ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', endpoint: `ws://127.0.0.1:27${id.length}0` }],
  ...over,
});
const job = (o = {}) => ({ capability: 'ai-captions', groupId: 'g1', payloadRef: 'r', ...o });

// The conformance suite, run against this provider. Hosted fallback is fixed at pool creation,
// so enable() swaps in a pool built with it.
registerConformance(test, async () => {
  const h = harness();
  const f = { ...h, provider: h.pool };
  f.hosted = {
    calls: h.hostedCalls,
    enable(fn) {
      f.provider = createPool({
        ...h.config,
        hosted: { enabled: true, run: async (j) => { h.hostedCalls.push(j); return fn(j); } },
      });
    },
  };
  return f;
});

test('plugin declares contract v2, the interface and a truthful sovereignty block', () => {
  const { plugin } = harness();
  assert.equal(plugin.contractVersion, 2);
  assert.deepEqual(plugin.provides, [{ interface: INTERFACE_ID, kind: 'bespoke' }]);
  assert.equal(plugin.sovereignty.runsOn, 'member-hardware');
  assert.ok(plugin.sovereignty.externalServices.length >= 2);
  for (const s of plugin.sovereignty.externalServices) {
    assert.equal(s.defaultEnabled, false);
    assert.equal(s.optional, true);
  }
  assert.equal(typeof plugin.health, 'function');
});

test('sovereignty says mixed only when a hosted provider is switched on', () => {
  const { plugin } = harness({ hosted: { enabled: true, run: async () => ({ ok: true }) } });
  assert.equal(plugin.sovereignty.runsOn, 'mixed');
});

test('registration is fail-closed without enrollment tokens', async () => {
  const { pool } = harness({ enrollmentTokens: [] });
  const r = await pool.registerNode(reg('node-a'), CRED);
  assert.equal(r.error, 'enrollment-not-configured');
});

test('invalid registration is rejected with reasons', async () => {
  const { pool } = harness();
  const r = await pool.registerNode({ nodeId: 'x', hardwareOwner: 'nobody', capabilities: [] }, CRED);
  assert.equal(r.error, 'invalid-registration');
  assert.ok(r.errors.length >= 2);
});

test('scheduler prefers a warm node over a colder, less-loaded one', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  const a = await h.pool.registerNode(reg('node-a'), CRED);
  const b = await h.pool.registerNode(reg('node-b'), CRED);
  await h.pool.heartbeat('node-b', { leaseId: b.leaseId, warm: [{ capability: 'ai-captions', model: 'parakeet-tdt-0.6b' }] });
  h.attachWorker('node-a', async () => ({ ok: true })); h.attachWorker('node-b', async () => ({ ok: true }));
  const r = await h.pool.submit(job());
  assert.equal(r.nodeId, 'node-b');
  assert.equal(h.dispatched[0].job.warm, true);
  assert.ok(a.ok);
});

test('without warm nodes the least loaded wins, then owner preference, then id', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  const m = await h.pool.registerNode(reg('node-m', 'member', { maxConcurrent: 2 }), CRED);
  const o = await h.pool.registerNode(reg('node-o', 'organisation', { maxConcurrent: 2 }), CRED);
  h.attachWorker('node-m', async () => ({ ok: true })); h.attachWorker('node-o', async () => ({ ok: true }));
  assert.equal((await h.pool.submit(job())).nodeId, 'node-o'); // organisation-first by default
  // heartbeat both to clear warm state so only load and preference differ
  await h.pool.heartbeat('node-m', { leaseId: m.leaseId, warm: [] });
  await h.pool.heartbeat('node-o', { leaseId: o.leaseId, warm: [] });
  await h.pool.heartbeat('node-o', { leaseId: o.leaseId, load: 0.9 });
  assert.equal((await h.pool.submit(job())).nodeId, 'node-m'); // lighter load beats preference

  const h2 = harness({ ownerPreference: 'member-first' });
  h2.setGrant('g1', 'ai-captions', 'owned-only');
  await h2.pool.registerNode(reg('node-m', 'member'), CRED);
  await h2.pool.registerNode(reg('node-o', 'organisation'), CRED);
  h2.attachWorker('node-m', async () => ({ ok: true })); h2.attachWorker('node-o', async () => ({ ok: true }));
  assert.equal((await h2.pool.submit(job())).nodeId, 'node-m');
});

test('a busy node is skipped and the job goes to the next', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  await h.pool.registerNode(reg('node-b'), CRED);
  let release;
  h.attachWorker('node-a', () => new Promise((res) => { release = () => res({ ok: true }); }));
  h.attachWorker('node-b', async () => ({ ok: true }));
  const first = h.pool.submit(job());
  await new Promise((r) => setImmediate(r));
  const second = await h.pool.submit(job());
  assert.equal(second.nodeId, 'node-b');
  release();
  assert.equal((await first).nodeId, 'node-a');
});

test('a failing node is retried on another node and usage is one event', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  await h.pool.registerNode(reg('node-b'), CRED);
  h.attachWorker('node-a', async () => ({ ok: false, error: 'oom' }));
  h.attachWorker('node-b', async () => ({ ok: true, result: 1 }));
  const r = await h.pool.submit(job());
  assert.equal(r.status, 'completed');
  assert.equal(r.nodeId, 'node-b');
  assert.equal(h.usage.length, 1);
});

test('owned-only: all nodes fail gives no-owned-capacity, hosted untouched', async () => {
  const hostedCalls = [];
  const h = harness({ hosted: { enabled: true, run: async (j) => { hostedCalls.push(j); return { ok: true }; } } });
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', async () => ({ ok: false, error: 'boom' }));
  const r = await h.pool.submit(job());
  assert.equal(r.status, 'no-owned-capacity');
  assert.match(r.reason, /owned-only/);
  assert.equal(hostedCalls.length, 0);
  assert.equal(h.usage.length, 1);
  assert.equal(h.usage[0].ok, false);
});

test('allow-hosted-fallback uses hosted only after owned capacity is exhausted', async () => {
  const hostedCalls = [];
  const h = harness({ hosted: { enabled: true, run: async (j) => { hostedCalls.push(j); return { ok: true, result: 'h', model: 'asr-1.0' }; } } });
  h.setGrant('g1', 'ai-captions', 'allow-hosted-fallback');
  const r = await h.pool.submit(job());
  assert.equal(r.status, 'completed');
  assert.equal(r.hardwareOwner, 'third-party');
  assert.equal(h.usage[0].hardwareOwner, 'third-party');
  assert.equal(h.usage[0].nodeId, null);
  assert.equal(hostedCalls.length, 1);
  // with an owned node up, hosted is not touched
  await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', async () => ({ ok: true }));
  assert.equal((await h.pool.submit(job())).nodeId, 'node-a');
  assert.equal(hostedCalls.length, 1);
});

test('allow-hosted-fallback with hosted disabled reports no-capacity', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'allow-hosted-fallback');
  assert.equal((await h.pool.submit(job())).status, 'no-capacity');
});

test('a grant with an unknown hardwarePolicy is treated as owned-only', async () => {
  const hostedCalls = [];
  const h = harness({ hosted: { enabled: true, run: async (j) => { hostedCalls.push(j); return { ok: true }; } } });
  h.config.grants.check = () => ({ enabled: true, hardwarePolicy: 'anything' });
  const r = await h.pool.submit(job());
  assert.equal(r.status, 'no-owned-capacity');
  assert.equal(hostedCalls.length, 0);
});

test('a grants backend that throws denies the job', async () => {
  const h = harness({ grants: { check: () => { throw new Error('down'); } } });
  assert.equal((await h.pool.submit(job())).status, 'denied');
});

test('heartbeat expiry: unavailable after the lease, available again after a beat', async () => {
  const h = harness();
  const l = await h.pool.registerNode(reg('node-a'), CRED);
  assert.equal(h.pool.listNodes()[0].status, 'available');
  h.advance(29_000);
  assert.equal(h.pool.listNodes()[0].status, 'available');
  h.advance(2_000);
  const n = h.pool.listNodes()[0];
  assert.equal(n.status, 'unavailable');
  assert.equal(n.unavailableReason, 'lease-expired');
  await h.pool.heartbeat('node-a', { leaseId: l.leaseId });
  assert.equal(h.pool.listNodes()[0].status, 'available');
});

test('paused nodes get no work, even while heartbeating', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  const l = await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', async () => ({ ok: true }));
  await h.pool.heartbeat('node-a', { leaseId: l.leaseId, paused: true });
  assert.equal((await h.pool.submit(job())).status, 'no-owned-capacity');
  await h.pool.heartbeat('node-a', { leaseId: l.leaseId, paused: false });
  assert.equal((await h.pool.submit(job())).status, 'completed');
});

test('availability windows gate scheduling, including windows that cross midnight', () => {
  const day = [{ start: '09:00', end: '17:00', days: [1] }]; // Monday
  assert.equal(inAvailabilityWindow(day, T0), true); // Mon 12:00 UTC
  assert.equal(inAvailabilityWindow(day, T0 + 6 * 3600e3), false); // 18:00
  assert.equal(inAvailabilityWindow(day, T0 + 24 * 3600e3), false); // Tue 12:00
  const night = [{ start: '22:00', end: '06:00', days: [1] }];
  assert.equal(inAvailabilityWindow(night, T0 + 11 * 3600e3), true); // Mon 23:00
  assert.equal(inAvailabilityWindow(night, T0 + 17 * 3600e3), true); // Tue 05:00 still Monday's window
  assert.equal(inAvailabilityWindow(night, T0 + 19 * 3600e3), false); // Tue 07:00
  assert.equal(inAvailabilityWindow([{ start: '09:00', end: '17:00', utcOffsetMin: -300 }], T0), false); // 07:00 local
  assert.equal(inAvailabilityWindow([{ start: '09:00', end: '17:00', utcOffsetMin: -180 }], T0), true); // 09:00 local
  assert.equal(inAvailabilityWindow([], T0), true);
});

test('a node outside its window is unavailable', async () => {
  const h = harness();
  await h.pool.registerNode(reg('node-a', 'member', { availability: [{ start: '20:00', end: '23:00' }] }), CRED);
  const n = h.pool.listNodes()[0];
  assert.equal(n.unavailableReason, 'outside-window');
});

test('usage events carry no member ids, audio or text', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', async () => ({ ok: true, result: { text: 'secret words' } }));
  await h.pool.submit(job({ groupId: 'g1', payloadRef: 'audio://member-42/abc' }));
  const text = JSON.stringify(h.usage);
  assert.ok(!text.includes('secret words'));
  assert.ok(!text.includes('member-42'));
  assert.ok(!text.includes('g1'));
});

test('a throwing usage sink does not fail the job and is surfaced in health', async () => {
  const h = harness({ usageSink: { record() { throw new Error('ledger down'); } } });
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', async () => ({ ok: true }));
  assert.equal((await h.pool.submit(job())).status, 'completed');
  const health = await h.plugin.health();
  assert.ok(health.probes.find((p) => p.name === 'usage-events' && p.status === 'degraded'));
});

test('a job that times out is cancelled and counted as failed on that node', async () => {
  const h = harness({ jobTimeoutMs: 20, maxAttempts: 1 });
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  h.attachWorker('node-a', () => new Promise(() => {}));
  const r = await h.pool.submit(job());
  assert.equal(r.status, 'no-owned-capacity');
  assert.match(r.reason, /timeout/);
});

test('health: zero nodes is unknown, never ok', async () => {
  const h = harness();
  const r = await h.plugin.health();
  assert.equal(r.status, 'unknown');
  assert.equal(r.probes.find((p) => p.name === 'node-registry').status, 'unknown');
});

test('health: registered but all expired is degraded; one live node with a sink is ok', async () => {
  const h = harness();
  const l = await h.pool.registerNode(reg('node-a'), CRED);
  h.advance(120_000);
  assert.equal((await h.plugin.health()).status, 'degraded');
  await h.pool.heartbeat('node-a', { leaseId: l.leaseId });
  const ok = await h.plugin.health();
  assert.equal(ok.status, 'ok');
  assert.equal(ok.details.ownedCapacity['ai-captions'].owned.available, 1);
});

test('health: hosted fallback does not make an empty pool ok; required capability missing degrades', async () => {
  const h = harness({ hosted: { enabled: true, run: async () => ({ ok: true }) }, requiredCapabilities: ['ai-translation'] });
  const l = await h.pool.registerNode(reg('node-a'), CRED);
  void l;
  const r = await h.plugin.health();
  assert.equal(r.status, 'degraded');
  assert.equal(r.details.hostedFallbackEnabled, true);
});

test('health without a usage sink is unknown (usage not accounted)', async () => {
  const h = harness({ usageSink: null });
  await h.pool.registerNode(reg('node-a'), CRED);
  const r = await h.plugin.health();
  assert.equal(r.status, 'unknown');
});

test('lookup returns ordered endpoints and the hosted allowance; denied without grant', async () => {
  const h = harness();
  assert.equal((await h.pool.lookup({ capability: 'ai-captions', groupId: 'g1' })).status, 'denied');
  h.setGrant('g1', 'ai-captions', 'owned-only');
  assert.equal((await h.pool.lookup({ capability: 'ai-captions', groupId: 'g1' })).status, 'no-owned-capacity');
  await h.pool.registerNode(reg('node-a', 'member'), CRED);
  await h.pool.registerNode(reg('node-b', 'organisation'), CRED);
  const r = await h.pool.lookup({ capability: 'ai-captions', groupId: 'g1' });
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.candidates.map((c) => c.nodeId), ['node-b', 'node-a']);
  assert.equal(r.hostedFallbackAllowed, false);
  assert.ok(r.candidates[0].endpoint.startsWith('ws://'));
});

test('reportStream emits a usage event with the node owner and no extras', async () => {
  const h = harness();
  await h.pool.registerNode(reg('node-a', 'organisation'), CRED);
  h.pool.reportStream({ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', nodeId: 'node-a', durationMs: 5000, ok: true, text: 'leak' });
  assert.equal(h.usage[0].hardwareOwner, 'organisation');
  assert.equal(h.usage[0].durationMs, 5000);
  assert.ok(!JSON.stringify(h.usage).includes('leak'));
  h.pool.reportStream({ capability: 'ai-captions', hosted: true, durationMs: 1 });
  assert.equal(h.usage[1].hardwareOwner, 'third-party');
});

test('warm hints go to the best cold node, once, and respect the grant', async () => {
  const h = harness();
  await h.pool.registerNode(reg('node-a'), CRED);
  assert.equal((await h.pool.warm({ capability: 'ai-captions', groupId: 'g1' })).hinted, null);
  h.setGrant('g1', 'ai-captions', 'owned-only');
  assert.equal((await h.pool.warm({ capability: 'ai-captions', groupId: 'g1' })).hinted, 'node-a');
  assert.equal(h.dispatched.at(-1).message.action, 'warm');
});

test('node RPC over the long-poll transport: register, poll, run job, answer', async () => {
  let now = T0;
  const usage = [];
  const transport = createPollTransport();
  const plugin = createComputePlugin({
    clock: () => now, transport, enrollmentTokens: [CRED], usageSink: { record: (e) => usage.push(e) },
    grants: { check: () => ({ enabled: true, hardwarePolicy: 'owned-only' }) },
  });
  const rpc = plugin.nodeRpc;
  assert.equal((await rpc.handle('register', { registration: reg('node-a'), credential: 'bad' })).status, 403);
  const r = await rpc.handle('register', { registration: reg('node-a'), credential: CRED });
  assert.equal(r.status, 200);
  const { leaseId } = r.body;
  assert.equal((await rpc.handle('poll', { nodeId: 'node-a', leaseId: 'forged', waitMs: 1 })).status, 401);
  const polling = rpc.handle('poll', { nodeId: 'node-a', leaseId, waitMs: 5000 });
  const submitted = plugin.inference.submit(job());
  const got = (await polling).body.message;
  assert.equal(got.type, 'job');
  assert.equal(got.payloadRef, 'r');
  // another node cannot answer this job
  assert.equal(transport.complete('node-z', got.jobId, { ok: true }), false);
  assert.equal((await rpc.handle('result', { nodeId: 'node-a', leaseId, jobId: got.jobId, ok: true, result: { n: 1 } })).status, 200);
  const done = await submitted;
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.result, { n: 1 });
  assert.equal(usage.length, 1);
  assert.equal((await rpc.handle('deregister', { nodeId: 'node-a', leaseId })).status, 200);
  assert.equal(plugin.inference.listNodes()[0].status, 'unavailable');
});

test('poll returns null when nothing arrives within the wait', async () => {
  const t = createPollTransport({ setTimer: (fn) => { setImmediate(fn); return 1; }, clearTimer() {} });
  assert.equal(await t.poll('node-a', 10), null);
});

test('createNodeRpc rejects unknown operations', async () => {
  const pool = createPool({ enrollmentTokens: [CRED] });
  assert.equal((await createNodeRpc({ pool }).handle('nope')).status, 404);
});

test('service RPC: lookup, report-stream and nodes', async () => {
  const h = harness();
  h.setGrant('g1', 'ai-captions', 'owned-only');
  await h.pool.registerNode(reg('node-a'), CRED);
  const rpc = h.plugin.serviceRpc;
  const l = await rpc.handle('lookup', { capability: 'ai-captions', groupId: 'g1', junk: 1 });
  assert.equal(l.body.candidates[0].nodeId, 'node-a');
  assert.equal((await rpc.handle('report-stream', { capability: 'ai-captions', nodeId: 'node-a', durationMs: 10 })).status, 200);
  assert.equal((await rpc.handle('report-stream', {})).status, 400);
  assert.equal(h.usage.length, 1);
  assert.equal((await rpc.handle('nodes')).body.nodes.length, 1);
  assert.equal((await rpc.handle('x')).status, 404);
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Conformance suite for ai-inference/v1. Any provider can run it:
 *
 *   import test from 'node:test';
 *   import { registerConformance } from './conformance.mjs';
 *   registerConformance(test, async () => ({ provider, advance, setGrant, attachWorker, usage }));
 *
 * makeFixture() returns a fresh, empty provider plus test controls:
 *   provider                   object implementing the operations in interface.mjs
 *   advance(ms)                move the provider's clock forward
 *   setGrant(groupId, capability, hardwarePolicy | null)   null switches the grant off
 *   attachWorker(nodeId, fn)   make that node answer jobs: fn(job) -> { ok, result?, error? }
 *   usage                      array that receives every usage event the provider emits
 *   enrollmentCredential       credential that registerNode accepts
 *   hosted? { enable(fn), calls }   only if the provider supports hosted fallback
 *   health? ()                 optional plugin-level health() for the honesty case
 */
import assert from 'node:assert/strict';
import { INTERFACE_ID, OPERATIONS, JOB_STATUSES as S } from './interface.mjs';

const reg = (over = {}) => ({
  nodeId: 'node-a',
  hardwareOwner: 'member',
  capabilities: [{ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', vramMb: 6000 }],
  ...over,
});
const job = (over = {}) => ({ capability: 'ai-captions', model: 'parakeet-tdt-0.6b', groupId: 'g1', payloadRef: 'ref-1', ...over });

async function join(f, over) {
  const r = await f.provider.registerNode(reg(over), f.enrollmentCredential);
  assert.equal(r.ok, true, `registerNode failed: ${JSON.stringify(r)}`);
  f.attachWorker(over && over.nodeId ? over.nodeId : 'node-a', async () => ({ ok: true, result: { text: 'x' } }));
  return r;
}

export const conformanceCases = [
  {
    name: `${INTERFACE_ID}: provider implements every operation`,
    async run(f) {
      for (const op of OPERATIONS) assert.equal(typeof f.provider[op], 'function', `missing ${op}`);
    },
  },
  {
    name: 'registration without a valid credential is refused',
    async run(f) {
      const r = await f.provider.registerNode(reg(), 'not-the-credential');
      assert.equal(r.ok, false);
      assert.deepEqual(await f.provider.listNodes(), []);
    },
  },
  {
    name: 'a malformed job is reported invalid, not thrown',
    async run(f) {
      const r = await f.provider.submit({ capability: 'ai-captions' });
      assert.equal(r.status, S.invalid);
    },
  },
  {
    name: 'a group without the grant is denied and nothing runs',
    async run(f) {
      await join(f);
      const r = await f.provider.submit(job());
      assert.equal(r.status, S.denied);
      assert.equal(f.usage.length, 0);
    },
  },
  {
    name: 'owned-only with no node returns an explicit no-owned-capacity result',
    async run(f) {
      f.setGrant('g1', 'ai-captions', 'owned-only');
      const r = await f.provider.submit(job());
      assert.equal(r.status, S.noOwnedCapacity);
      assert.equal(r.hardwareOwner, null);
    },
  },
  {
    name: 'owned-only never reaches hosted even when hosted is enabled',
    async run(f) {
      if (!f.hosted) return;
      f.hosted.enable(async () => ({ ok: true, result: { text: 'hosted' } }));
      f.setGrant('g1', 'ai-captions', 'owned-only');
      const r = await f.provider.submit(job());
      assert.equal(r.status, S.noOwnedCapacity);
      assert.equal(f.hosted.calls.length, 0);
    },
  },
  {
    name: 'a registered node runs the job and one usage event is emitted',
    async run(f) {
      f.setGrant('g1', 'ai-captions', 'owned-only');
      await join(f);
      const r = await f.provider.submit(job());
      assert.equal(r.status, S.completed);
      assert.equal(r.nodeId, 'node-a');
      assert.equal(r.hardwareOwner, 'member');
      assert.equal(f.usage.length, 1);
      const e = f.usage[0];
      assert.equal(e.type, 'inference');
      assert.equal(e.nodeId, 'node-a');
      assert.equal(e.ok, true);
      assert.equal(e.providerId, 'compute-pool');
      assert.deepEqual(
        Object.keys(e).sort(),
        ['capability', 'durationMs', 'hardwareOwner', 'model', 'nodeId', 'ok', 'providerId', 'startedAt', 'type'],
      );
    },
  },
  {
    name: 'a node that stops heartbeating becomes unavailable but stays listed',
    async run(f) {
      f.setGrant('g1', 'ai-captions', 'owned-only');
      await join(f);
      f.advance(10 * 60 * 1000);
      const nodes = await f.provider.listNodes();
      assert.equal(nodes.length, 1);
      assert.equal(nodes[0].status, 'unavailable');
      const r = await f.provider.submit(job());
      assert.equal(r.status, S.noOwnedCapacity);
    },
  },
  {
    name: 'a heartbeat from an expired node brings it back',
    async run(f) {
      f.setGrant('g1', 'ai-captions', 'owned-only');
      const lease = await join(f);
      f.advance(10 * 60 * 1000);
      const hb = await f.provider.heartbeat('node-a', { leaseId: lease.leaseId });
      assert.equal(hb.ok, true);
      assert.equal((await f.provider.listNodes())[0].status, 'available');
    },
  },
  {
    name: 'a heartbeat with the wrong lease is refused',
    async run(f) {
      await join(f);
      const hb = await f.provider.heartbeat('node-a', { leaseId: 'forged' });
      assert.equal(hb.ok, false);
    },
  },
  {
    name: 'listNodes carries no credentials',
    async run(f) {
      await join(f);
      const text = JSON.stringify(await f.provider.listNodes());
      assert.ok(!text.includes(f.enrollmentCredential));
      assert.ok(!/leaseId/.test(text));
    },
  },
  {
    name: 'capacity reports owned capacity per capability',
    async run(f) {
      await join(f);
      const c = await f.provider.capacity();
      assert.equal(c['ai-captions'].owned.available, 1);
    },
  },
  {
    name: 'health is not ok with zero registered nodes',
    async run(f) {
      if (!f.health) return;
      const h = await f.health();
      assert.notEqual(h.status, 'ok');
    },
  },
];

export async function runConformance(makeFixture) {
  const results = [];
  for (const c of conformanceCases) {
    try {
      await c.run(await makeFixture());
      results.push({ name: c.name, ok: true });
    } catch (error) {
      results.push({ name: c.name, ok: false, error });
    }
  }
  return results;
}

export function registerConformance(test, makeFixture) {
  for (const c of conformanceCases) {
    test(c.name, async () => c.run(await makeFixture()));
  }
}

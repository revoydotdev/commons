// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * compute: contract v2 provider of ai-inference/v1.
 *
 * Inference is served from hardware the network owns: members' GPUs, a hub's
 * mini-PC, laptops that come and go. Nodes dial in (no inbound ports on member
 * machines). Hosted APIs are used only when a group's grant says
 * 'allow-hosted-fallback' AND the deployment has switched a hosted provider on.
 */
import { INTERFACE_ID, CAPABILITIES } from './interface.mjs';
import { createPool } from './pool.mjs';
import { createNodeRpc, createServiceRpc } from './rpc.mjs';

export const PLUGIN_ID = 'compute';

const HOSTED_SERVICES = [
  {
    name: 'OpenRouter',
    purpose: 'ASR fallback when no owned node is available',
    dataShared: ['audio'],
    optional: true,
    defaultEnabled: false,
    exitPath: 'leave disabled; the pool serves owned hardware only',
  },
  {
    name: 'MiniMax',
    purpose: 'ASR fallback when no owned node is available',
    dataShared: ['audio'],
    optional: true,
    defaultEnabled: false,
    exitPath: 'leave disabled; the pool serves owned hardware only',
  },
];

function probe(name, status, message, details) {
  return { name, status, message, ...(details ? { details } : {}) };
}

function report(probes, details) {
  const order = { ok: 0, unknown: 1, degraded: 2, down: 3 };
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  let status = 'ok';
  for (const p of probes) {
    counts[p.status] += 1;
    if (order[p.status] > order[status]) status = p.status;
  }
  if (probes.length === 0) status = 'unknown';
  return {
    pluginId: PLUGIN_ID,
    status,
    probes,
    total: probes.length,
    counts,
    summary: probes.map((p) => `${p.name}: ${p.status}`).join('; '),
    checkedAt: new Date(details.now).toISOString(),
    details: details.extra,
  };
}

export function createComputePlugin(config = {}) {
  const pool = config.pool || createPool(config);
  const required = Array.isArray(config.requiredCapabilities) ? config.requiredCapabilities : [];
  const hostedOn = pool.hostedEnabled();
  const usageConfigured = Boolean(config.usageSink && typeof config.usageSink.record === 'function');
  const clock = config.clock || Date.now;

  return {
    id: PLUGIN_ID,
    contractVersion: 2,
    capabilities: [...CAPABILITIES],
    provides: [{ interface: INTERFACE_ID, kind: 'bespoke' }],
    versionPins: Object.freeze([]),
    sovereignty: {
      runsOn: hostedOn ? 'mixed' : 'member-hardware',
      upstream: null,
      dataLocation:
        'Job input is fetched and processed on the node that runs it. The pool keeps node metadata, leases and counters in memory only.',
      externalServices: HOSTED_SERVICES.map((s) => ({ ...s })),
      exitPath:
        'Stop the pool and the node agents. Nothing is stored that needs exporting; nodes re-register against any pool that implements ai-inference/v1.',
    },
    infra: { services: ['compute-pool'], requiredEnv: [] },

    inference: pool,
    nodeRpc: createNodeRpc({ pool }),
    serviceRpc: createServiceRpc({ pool }),

    async health() {
      const now = clock();
      const nodes = pool.listNodes();
      const cap = pool.capacity();
      const probes = [];
      if (nodes.length === 0) {
        probes.push(probe('node-registry', 'unknown', 'no node has registered; owned capacity is unknown, not zero-by-design'));
      } else {
        const up = nodes.filter((n) => n.status === 'available').length;
        probes.push(
          up === 0
            ? probe('node-registry', 'degraded', `${nodes.length} registered, none available`)
            : probe('node-registry', 'ok', `${up} of ${nodes.length} registered nodes available`),
        );
      }
      const caps = new Set([...Object.keys(cap), ...required]);
      for (const c of caps) {
        const owned = (cap[c] && cap[c].owned) || { available: 0, registered: 0 };
        if (owned.available > 0) probes.push(probe(`capacity:${c}`, 'ok', `${owned.available} owned node(s) available`));
        else if (required.includes(c)) probes.push(probe(`capacity:${c}`, nodes.length === 0 ? 'unknown' : 'degraded', 'no owned node available for a required capability'));
        else probes.push(probe(`capacity:${c}`, 'degraded', `${owned.registered} registered, none available`));
      }
      if (!usageConfigured) probes.push(probe('usage-events', 'unknown', 'no usage sink configured; inference is not being accounted'));
      else if (pool.counters.usageSinkErrors > 0) probes.push(probe('usage-events', 'degraded', `${pool.counters.usageSinkErrors} usage event(s) failed to record`));
      else probes.push(probe('usage-events', 'ok', 'usage sink configured'));
      return report(probes, {
        now,
        extra: { ownedCapacity: cap, hostedFallbackEnabled: hostedOn, counters: { ...pool.counters } },
      });
    },
  };
}

export default createComputePlugin;

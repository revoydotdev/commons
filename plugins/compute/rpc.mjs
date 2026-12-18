// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Node-facing protocol, as plain functions so any HTTP layer can mount it.
 * Nodes only ever make outbound HTTPS requests:
 *
 *   POST register   { registration, credential }      -> lease
 *   POST heartbeat  { nodeId, leaseId, load, warm, paused, availability }
 *   POST poll       { nodeId, leaseId, waitMs }       -> { message | null }  (long-poll)
 *   POST result     { nodeId, leaseId, jobId, ok, result, error }
 *   POST deregister { nodeId, leaseId }
 *
 * A node is identified after registration by its lease id; a stale or unknown
 * lease gets 401 and must register again.
 */
export function createNodeRpc({ pool, maxPollMs = 30000 }) {
  const transport = pool.transport;
  const live = (nodeId, leaseId) => {
    const n = pool.registry.get(nodeId);
    return Boolean(n && n.leaseId === leaseId && !n.retired);
  };
  const unauth = { status: 401, body: { ok: false, error: 'unknown-lease' } };

  return {
    async handle(op, body = {}) {
      switch (op) {
        case 'register': {
          const r = await pool.registerNode(body.registration, body.credential);
          if (r.ok) return { status: 200, body: r };
          return { status: r.error === 'invalid-registration' ? 400 : 403, body: r };
        }
        case 'heartbeat': {
          const r = pool.heartbeat(body.nodeId, body);
          return r.ok ? { status: 200, body: r } : unauth;
        }
        case 'poll': {
          if (!live(body.nodeId, body.leaseId)) return unauth;
          if (typeof transport.poll !== 'function') return { status: 501, body: { ok: false, error: 'transport-has-no-poll' } };
          const wait = Math.min(maxPollMs, Math.max(0, Number(body.waitMs) || 25000));
          const message = await transport.poll(body.nodeId, wait);
          return { status: 200, body: { ok: true, message } };
        }
        case 'result': {
          if (!live(body.nodeId, body.leaseId)) return unauth;
          const accepted = transport.complete(body.nodeId, body.jobId, { ok: body.ok, result: body.result, error: body.error });
          return { status: accepted ? 200 : 404, body: { ok: accepted } };
        }
        case 'deregister': {
          const r = pool.deregisterNode(body.nodeId, body.leaseId);
          return r.ok ? { status: 200, body: r } : unauth;
        }
        default:
          return { status: 404, body: { ok: false, error: 'unknown-operation' } };
      }
    },
  };
}

/**
 * Deployment-facing protocol, for callers that run inference themselves and only need the pool to
 * choose hardware (the live-caption router). The HTTP layer must authenticate the caller first.
 *
 *   POST lookup        { capability, groupId, model? }  -> { status, candidates[], hostedFallbackAllowed }
 *   POST warm          { capability, groupId, model? }  -> { hinted }
 *   POST report-stream { capability, model?, nodeId?, hosted?, durationMs, ok }
 *   GET  nodes / capacity
 */
export function createServiceRpc({ pool }) {
  const pick = (b) => ({ capability: b.capability, groupId: b.groupId, ...(b.model ? { model: b.model } : {}) });
  return {
    async handle(op, body = {}) {
      switch (op) {
        case 'lookup':
          return { status: 200, body: await pool.lookup(pick(body)) };
        case 'warm':
          return { status: 200, body: await pool.warm(pick(body)) };
        case 'report-stream': {
          const r = pool.reportStream({
            capability: body.capability,
            model: body.model,
            nodeId: body.nodeId,
            hosted: body.hosted === true,
            durationMs: body.durationMs,
            ok: body.ok,
          });
          return { status: r.ok ? 200 : 400, body: r };
        }
        case 'nodes':
          return { status: 200, body: { nodes: pool.listNodes() } };
        case 'capacity':
          return { status: 200, body: pool.capacity() };
        default:
          return { status: 404, body: { ok: false, error: 'unknown-operation' } };
      }
    },
  };
}

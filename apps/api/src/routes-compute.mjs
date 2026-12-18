// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * HTTP mounts for the compute plugin.
 *
 *   POST /node/<op>            node agents (register, heartbeat, poll, result, deregister).
 *                              Authorization: Bearer <per-node token>. The token identifies one
 *                              node id; a body naming a different node id is refused (403).
 *   POST /api/compute/lookup|warm|report-stream, GET /api/compute/nodes|capacity
 *                              pool callers (for example the live-caption router).
 *                              Authorization: Bearer <service token>.
 *
 * Fail closed: with no node tokens configured every /node/ request is 401; with no service
 * token configured every /api/compute/ request is 503. Tokens are never logged or echoed.
 * @license AGPL-3.0-or-later
 */
import { Buffer } from 'node:buffer';
import { bearerToken, matchToken, safeEqual } from './auth-tokens.mjs';

const NODE_OPS = new Set(['register', 'heartbeat', 'poll', 'result', 'deregister']);
const SERVICE_GET = new Set(['nodes', 'capacity']);
const SERVICE_POST = new Set(['lookup', 'warm', 'report-stream']);

function send(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

/** Verify a node token against the nodeId it claims. Returns the status to refuse with, or 0. */
export function nodeAuthStatus(nodeTokens, token, claimedNodeId) {
  const owner = matchToken(nodeTokens, token);
  if (owner === null) return 401;
  return owner === claimedNodeId ? 0 : 403;
}

export function createComputeRoutes({ plugin, nodeTokens = {}, serviceToken = null, readBody }) {
  return async function handleCompute(req, res, pathname) {
    const method = (req.method ?? 'GET').toUpperCase();

    if (pathname.startsWith('/node/')) {
      const op = pathname.slice('/node/'.length);
      if (!NODE_OPS.has(op)) {
        send(res, 404, { ok: false, error: 'unknown-operation' });
        return true;
      }
      if (method !== 'POST') {
        send(res, 405, { error: 'method_not_allowed', allowed: ['POST'] }, { allow: 'POST' });
        return true;
      }
      const token = bearerToken(req);
      if (matchToken(nodeTokens, token) === null) {
        send(res, 401, { ok: false, error: 'unauthorised' }, { 'www-authenticate': 'Bearer' });
        return true;
      }
      const body = await readBody(req);
      const claimed = op === 'register' ? body?.registration?.nodeId : body?.nodeId;
      const refused = nodeAuthStatus(nodeTokens, token, claimed);
      if (refused) {
        send(res, refused, { ok: false, error: refused === 403 ? 'token-not-valid-for-node' : 'unauthorised' });
        return true;
      }
      const out = await plugin.nodeRpc.handle(op, op === 'register' ? { ...body, credential: token } : body);
      send(res, out.status, out.body);
      return true;
    }

    if (pathname.startsWith('/api/compute/')) {
      const op = pathname.slice('/api/compute/'.length);
      const known = SERVICE_GET.has(op) || SERVICE_POST.has(op);
      if (!known) {
        send(res, 404, { ok: false, error: 'unknown-operation' });
        return true;
      }
      const allowed = SERVICE_GET.has(op) ? 'GET' : 'POST';
      if (method !== allowed) {
        send(res, 405, { error: 'method_not_allowed', allowed: [allowed] }, { allow: allowed });
        return true;
      }
      if (!serviceToken) {
        send(res, 503, { ok: false, error: 'service-token-not-configured' });
        return true;
      }
      if (!safeEqual(bearerToken(req) ?? '', serviceToken)) {
        send(res, 401, { ok: false, error: 'unauthorised' }, { 'www-authenticate': 'Bearer' });
        return true;
      }
      const body = allowed === 'POST' ? await readBody(req) : {};
      const out = await plugin.serviceRpc.handle(op, body);
      send(res, out.status, out.body);
      return true;
    }
    return false;
  };
}

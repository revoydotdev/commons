// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Admin routes for AI grants. Authenticated by the admin bearer token only; the acting admin's id
 * for the audit log comes from the X-Commons-Actor header (a short label, not a credential).
 *
 *   GET /api/admin/ai-grants[?groupId=]   current grants
 *   PUT /api/admin/ai-grants              { groupId, capability, enabled, hardwarePolicy? }
 *   GET /api/admin/ai-grants/audit        who changed what, and when
 *
 * No admin token configured: 503. Grants default to off and owned-only.
 * @license AGPL-3.0-or-later
 */
import { Buffer } from 'node:buffer';
import { bearerToken, safeEqual } from './auth-tokens.mjs';

const ACTOR_LABEL = /^[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$/;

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

export function createGrantRoutes({ governance, adminToken = null, readBody }) {
  return async function handleGrants(req, res, pathname, url) {
    if (pathname !== '/api/admin/ai-grants' && pathname !== '/api/admin/ai-grants/audit') return false;
    const method = (req.method ?? 'GET').toUpperCase();
    const allowed = pathname.endsWith('/audit') ? ['GET'] : ['GET', 'PUT'];
    if (!allowed.includes(method)) {
      send(res, 405, { error: 'method_not_allowed', allowed }, { allow: allowed.join(', ') });
      return true;
    }
    if (!adminToken) {
      send(res, 503, { error: 'admin-token-not-configured' });
      return true;
    }
    if (!safeEqual(bearerToken(req) ?? '', adminToken)) {
      send(res, 401, { error: 'unauthorised' }, { 'www-authenticate': 'Bearer' });
      return true;
    }
    if (pathname.endsWith('/audit')) {
      send(res, 200, { entries: governance.auditLog() });
      return true;
    }
    if (method === 'GET') {
      const groupId = url?.searchParams?.get('groupId') ?? undefined;
      send(res, 200, { grants: governance.listGrants(groupId) });
      return true;
    }
    const label = req.headers?.['x-commons-actor'];
    const actorId = typeof label === 'string' && ACTOR_LABEL.test(label) ? label : 'admin-token';
    const body = await readBody(req);
    try {
      const record = governance.setGrant({
        actor: { id: actorId, isAdmin: true },
        groupId: body.groupId,
        capability: body.capability,
        enabled: body.enabled,
        hardwarePolicy: body.hardwarePolicy,
      });
      send(res, 200, { ok: true, change: record });
    } catch (error) {
      if (error?.name === 'ValidationError') {
        send(res, 400, { error: String(error.code ?? 'validation_error').toLowerCase(), message: error.message });
      } else {
        throw error;
      }
    }
    return true;
  };
}

/**
 * GET /api/sovereignty: public-safe sovereignty report (no member data).
 * Returns true when it handled the request.
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import { Buffer } from 'node:buffer';

export function createSovereigntyRoutes({ getReport } = {}) {
  return async function handleSovereignty(req, res, pathname) {
    if (pathname !== '/api/sovereignty') return false;
    const method = (req.method ?? 'GET').toUpperCase();
    const send = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store',
        ...headers,
      });
      res.end(payload);
    };
    if (method !== 'GET') {
      send(405, { error: 'method_not_allowed', allowed: ['GET'] }, { allow: 'GET' });
      return true;
    }
    // An unavailable report is "unknown", never an empty all-clear.
    let report;
    try {
      report = getReport();
    } catch {
      report = null;
    }
    if (!report) {
      send(503, { status: 'unknown', error: 'sovereignty_report_unavailable' });
      return true;
    }
    send(200, report);
    return true;
  };
}

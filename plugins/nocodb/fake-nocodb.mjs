// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * A small fake NocoDB HTTP server (node:http) implementing the v2 meta and
 * data endpoints the tables adapter uses. For tests only. It is deliberately
 * stricter than lenient: unknown columns and wrongly-shaped values (a
 * multi-select sent as an array) are rejected with 400, so adapter bugs show
 * up as failures instead of silently round-tripping.
 */

import { createServer } from 'node:http';

const TOKEN = 'test-token';

export async function startFakeNocodb({ token = TOKEN } = {}) {
  const tables = new Map(); // id -> { id, title, columns, rows: Map, nextId }
  const requests = [];
  let seq = 0;

  const send = (res, status, body) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(text);
  };

  function colMeta(c, i) {
    return { id: `c${i}`, title: c.title, column_name: c.column_name ?? c.title, uidt: c.uidt, pk: Boolean(c.pk), colOptions: c.colOptions };
  }

  function addTable(def) {
    if ([...tables.values()].some((t) => t.title === def.title)) return null;
    const id = `tbl${++seq}`;
    const t = { id, title: def.title, columns: [], rows: new Map(), nextId: 1 };
    const cols = [...(def.columns ?? [])];
    if (!cols.some((c) => c.pk)) cols.unshift({ title: 'Id', uidt: 'ID', pk: true });
    cols.forEach((c) => t.columns.push(colMeta(c, t.columns.length)));
    t.columns.push({ id: 'cc', title: 'CreatedAt', uidt: 'CreatedTime', system: true });
    t.columns.push({ id: 'cu', title: 'UpdatedAt', uidt: 'LastModifiedTime', system: true });
    tables.set(id, t);
    return t;
  }

  function checkValue(col, v) {
    if (v === null) return true;
    switch (col.uidt) {
      case 'MultiSelect':
        return typeof v === 'string';
      case 'Attachment':
        return Array.isArray(v);
      case 'Checkbox':
        return typeof v === 'boolean';
      case 'Decimal':
      case 'Number':
        return typeof v === 'number';
      default:
        return typeof v === 'string' || typeof v === 'number';
    }
  }

  function writeRow(t, row, body, res) {
    for (const [k, v] of Object.entries(body)) {
      if (k === 'Id') continue;
      const col = t.columns.find((c) => c.title === k && !c.system && !c.pk);
      if (!col) return send(res, 400, { msg: `Column '${k}' not found` });
      if (!checkValue(col, v)) return send(res, 400, { msg: `Invalid value for '${k}'` });
      row[k] = v; // null stored as null: this server honours explicit null
    }
    row.UpdatedAt = new Date().toISOString();
    return null;
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    if (req.headers['xc-token'] !== token) return send(res, 401, { msg: 'Invalid token' });

    let m;
    const p = url.pathname;
    if ((m = p.match(/^\/api\/v2\/meta\/bases\/([^/]+)\/tables$/))) {
      if (req.method === 'GET') return send(res, 200, { list: [...tables.values()].map((t) => ({ id: t.id, title: t.title })) });
      if (req.method === 'POST') {
        const t = addTable(body);
        return t ? send(res, 200, { id: t.id, title: t.title }) : send(res, 400, { msg: `Duplicate table alias '${body.title}'` });
      }
    }
    if ((m = p.match(/^\/api\/v2\/meta\/tables\/([^/]+)$/)) && req.method === 'GET') {
      const t = tables.get(m[1]);
      return t ? send(res, 200, { id: t.id, title: t.title, columns: t.columns }) : send(res, 404, { msg: 'Table not found' });
    }
    if ((m = p.match(/^\/api\/v2\/meta\/tables\/([^/]+)\/columns$/)) && req.method === 'POST') {
      const t = tables.get(m[1]);
      if (!t) return send(res, 404, { msg: 'Table not found' });
      if (t.columns.some((c) => c.title === body.title)) return send(res, 400, { msg: `Duplicate column '${body.title}'` });
      t.columns.splice(t.columns.length - 2, 0, colMeta(body, t.columns.length));
      return send(res, 200, { id: t.id });
    }
    if ((m = p.match(/^\/api\/v2\/tables\/([^/]+)\/records(?:\/(\d+))?$/))) {
      const t = tables.get(m[1]);
      if (!t) return send(res, 404, { msg: 'Table not found' });
      const rowId = m[2] ? Number(m[2]) : null;
      if (req.method === 'GET' && rowId === null) {
        const limit = Number(url.searchParams.get('limit') ?? 25);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const all = [...t.rows.values()].sort((a, b) => a.Id - b.Id);
        const list = all.slice(offset, offset + limit);
        return send(res, 200, { list, pageInfo: { totalRows: all.length, isLastPage: offset + limit >= all.length } });
      }
      if (req.method === 'GET') {
        const r = t.rows.get(rowId);
        return r ? send(res, 200, r) : send(res, 404, { msg: 'Record not found' });
      }
      if (req.method === 'POST') {
        const row = { Id: t.nextId++, CreatedAt: new Date().toISOString() };
        const err = writeRow(t, row, body, res);
        if (err !== null) return undefined;
        t.rows.set(row.Id, row);
        return send(res, 200, { Id: row.Id });
      }
      if (req.method === 'PATCH') {
        for (const item of body) {
          const row = t.rows.get(item.Id);
          if (!row) return send(res, 404, { msg: 'Record not found' });
          if (writeRow(t, row, item, res) !== null) return undefined;
        }
        return send(res, 200, body.map((b) => ({ Id: b.Id })));
      }
      if (req.method === 'DELETE') {
        for (const item of body) t.rows.delete(item.Id);
        return send(res, 200, body.map((b) => ({ Id: b.Id })));
      }
    }
    return send(res, 404, { msg: `no route ${req.method} ${p}` });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    baseId: 'base1',
    requests,
    /** Seed a table directly, including column types the adapter cannot map. */
    seedTable({ title, columns, rows = [] }) {
      const t = addTable({ title, columns });
      for (const r of rows) {
        const row = { Id: t.nextId++, CreatedAt: new Date().toISOString(), UpdatedAt: new Date().toISOString(), ...r };
        t.rows.set(row.Id, row);
      }
      return t.id;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

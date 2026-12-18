// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * tables/v1 over NocoDB's REST API (v2 data and meta endpoints), for
 * deployments that keep NocoDB as their tables provider.
 *
 *   const tables = createNocodbTables({ baseUrl, token, baseId, fetch });
 *
 * `fetch` is injected (defaults to globalThis.fetch). Auth is NocoDB's
 * `xc-token` header. Table and row ids are NocoDB's own ids, as strings.
 *
 * What NocoDB cannot do is declared in capabilities() and refused with
 * TablesError('unsupported'), never faked:
 *  - audit: NocoDB keeps an audit log but it is not exposed through a stable
 *    public REST contract this adapter can rely on.
 *  - optimisticConcurrency: rows carry no version and the REST API has no
 *    compare-and-swap. Passing expectedVersion is refused rather than ignored.
 *  - linkToRow: NocoDB links use a separate relation API; not implemented.
 *  - callerIds: NocoDB assigns row and table ids.
 *
 * Unverified against a live NocoDB (tested against a fake): attachment writes
 * (sent as { url, title } objects), and how the server renders an unset
 * checkbox (null versus false).
 */

import {
  TablesError,
  diffValues,
  normalizeFieldDefs,
  normalizeValues,
  queryRows,
  rowsToCsv,
} from '../tables/interface.mjs';

const PAGE = 1000;

const TO_UIDT = {
  text: 'SingleLineText',
  longText: 'LongText',
  number: 'Decimal',
  boolean: 'Checkbox',
  date: 'Date',
  datetime: 'DateTime',
  singleSelect: 'SingleSelect',
  multiSelect: 'MultiSelect',
  email: 'Email',
  url: 'URL',
  'attachment-ref': 'Attachment',
};

const FROM_UIDT = {
  SingleLineText: 'text',
  PhoneNumber: 'text',
  LongText: 'longText',
  Number: 'number',
  Decimal: 'number',
  Currency: 'number',
  Percent: 'number',
  Rating: 'number',
  Year: 'number',
  Checkbox: 'boolean',
  Date: 'date',
  DateTime: 'datetime',
  SingleSelect: 'singleSelect',
  MultiSelect: 'multiSelect',
  Email: 'email',
  URL: 'url',
  Attachment: 'attachment-ref',
};

const SYSTEM_UIDT = new Set(['ID', 'CreatedTime', 'LastModifiedTime', 'CreatedBy', 'LastModifiedBy']);
const SYSTEM_TITLES = new Set(['Id', 'CreatedAt', 'UpdatedAt', 'nc_created_by', 'nc_updated_by']);

export const UNSUPPORTED = Object.freeze({
  audit: 'NocoDB audit log is not exposed through a stable public REST contract; use the native provider for row history',
  optimisticConcurrency: 'NocoDB rows have no version and the REST API has no compare-and-swap',
  linkToRow: 'NocoDB link columns use a separate relation API that this adapter does not implement',
  callerIds: 'NocoDB assigns table and row ids itself',
});

function unsupported(key) {
  return new TablesError('unsupported', UNSUPPORTED[key]);
}

function mapColumn(col) {
  if (col.pk || SYSTEM_UIDT.has(col.uidt) || SYSTEM_TITLES.has(col.title) || col.system) return { system: true };
  const type = FROM_UIDT[col.uidt];
  if (!type) {
    return {
      unmapped: {
        name: col.title,
        nocodbType: col.uidt,
        reason:
          col.uidt === 'LinkToAnotherRecord' || col.uidt === 'Links'
            ? 'link columns are not read by this adapter (relation API); re-create the relationship by hand after import'
            : `NocoDB type ${col.uidt} has no tables/v1 equivalent`,
      },
    };
  }
  const options = {};
  if (type === 'singleSelect' || type === 'multiSelect') {
    const opts = col.colOptions?.options ?? [];
    options.choices = opts.map((o) => o.title).filter((x) => typeof x === 'string' && x);
    if (options.choices.length === 0) {
      return { unmapped: { name: col.title, nocodbType: col.uidt, reason: 'select column has no options' } };
    }
  }
  return { field: { name: col.title, type, options, nocodbType: col.uidt } };
}

function fromWire(field, v) {
  if (v === undefined || v === null || v === '') return null;
  switch (field.type) {
    case 'multiSelect': {
      const list = Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean);
      return list.length ? list : null;
    }
    case 'date':
      return String(v).slice(0, 10);
    case 'datetime': {
      const ms = Date.parse(String(v));
      return Number.isNaN(ms) ? null : new Date(ms).toISOString();
    }
    case 'attachment-ref': {
      const list = (Array.isArray(v) ? v : []).map((a) => {
        const ref = a.url ?? a.path ?? a.signedUrl;
        return a.title ? { ref, name: a.title } : { ref };
      });
      return list.length ? list : null;
    }
    case 'number':
      return typeof v === 'number' ? v : Number(v);
    default:
      return v;
  }
}

function toWire(field, v) {
  if (v === null) return null; // explicit null: the whole point of clear semantics
  switch (field.type) {
    case 'multiSelect':
      return v.length ? v.join(',') : null;
    case 'attachment-ref':
      return v.length ? v.map((a) => (a.name ? { url: a.ref, title: a.name } : { url: a.ref })) : null;
    default:
      return v;
  }
}

export function createNocodbTables(config = {}) {
  const baseUrl = String(config.baseUrl ?? '').replace(/\/+$/, '');
  const { token, baseId } = config;
  const doFetch = config.fetch ?? globalThis.fetch;
  if (!baseUrl || !token || !baseId) throw new TypeError('createNocodbTables needs baseUrl, token and baseId');
  if (typeof doFetch !== 'function') throw new TypeError('no fetch available; inject config.fetch');

  async function call(method, path, { body, query } = {}) {
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    let res;
    try {
      res = await doFetch(`${baseUrl}${path}${qs}`, {
        method,
        headers: { 'xc-token': token, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new TablesError('upstream', `NocoDB unreachable: ${e?.message ?? e}`);
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON error body */
    }
    if (res.ok) return json;
    const msg = json?.msg ?? json?.message ?? text.slice(0, 200) ?? '';
    if (res.status === 404) throw new TablesError('not_found', `NocoDB: ${msg || 'not found'}`);
    if (res.status === 400 || res.status === 422) {
      if (/duplicate|already exist/i.test(msg)) throw new TablesError('conflict', `NocoDB: ${msg}`);
      throw new TablesError('validation', `NocoDB: ${msg}`);
    }
    throw new TablesError('upstream', `NocoDB ${res.status}: ${msg}`);
  }

  const tableCache = new Map();
  async function getTable(tableId) {
    const meta = await call('GET', `/api/v2/meta/tables/${encodeURIComponent(tableId)}`);
    const fields = [];
    const unmappedFields = [];
    for (const col of meta.columns ?? []) {
      const m = mapColumn(col);
      if (m.field) fields.push(m.field);
      else if (m.unmapped) unmappedFields.push(m.unmapped);
    }
    const table = { id: String(meta.id), name: meta.title, createdAt: meta.created_at ?? null, fields, unmappedFields };
    tableCache.set(table.id, table);
    return table;
  }

  function wireColumn(def) {
    if (def.type === 'link-to-row') throw unsupported('linkToRow');
    const col = { title: def.name, column_name: def.name, uidt: TO_UIDT[def.type] };
    if (def.options?.choices) col.colOptions = { options: def.options.choices.map((title) => ({ title })) };
    return col;
  }

  function rowOf(table, raw) {
    const values = {};
    for (const f of table.fields) values[f.name] = fromWire(f, raw[f.name]);
    return { id: String(raw.Id), version: null, values, createdAt: raw.CreatedAt ?? null, updatedAt: raw.UpdatedAt ?? null };
  }

  async function allRows(table) {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await call('GET', `/api/v2/tables/${encodeURIComponent(table.id)}/records`, {
        query: { limit: String(PAGE), offset: String(offset) },
      });
      const list = page?.list ?? [];
      out.push(...list.map((r) => rowOf(table, r)));
      if (list.length < PAGE || page?.pageInfo?.isLastPage) break;
    }
    return out;
  }

  const numId = (rowId) => {
    const n = Number(rowId);
    if (!Number.isInteger(n)) throw new TablesError('not_found', `row "${rowId}" not found`);
    return n;
  };
  const refuseVersion = (opts) => {
    if (opts?.expectedVersion !== undefined) throw unsupported('optimisticConcurrency');
    if (opts?.id !== undefined) throw unsupported('callerIds');
  };

  return {
    async capabilities() {
      return { audit: false, optimisticConcurrency: false, linkToRow: false, callerIds: false, unsupported: { ...UNSUPPORTED } };
    },

    async createTable({ id, name, fields } = {}) {
      if (id !== undefined) throw unsupported('callerIds');
      if (typeof name !== 'string' || !name.trim()) throw new TablesError('validation', 'table name is required');
      const defs = normalizeFieldDefs(fields ?? []);
      const created = await call('POST', `/api/v2/meta/bases/${encodeURIComponent(baseId)}/tables`, {
        body: {
          title: name.trim(),
          table_name: name.trim(),
          columns: [{ title: 'Id', column_name: 'id', uidt: 'ID', pk: true, ai: true }, ...defs.map(wireColumn)],
        },
      });
      return getTable(String(created.id));
    },

    getTable,

    async listTables() {
      const res = await call('GET', `/api/v2/meta/bases/${encodeURIComponent(baseId)}/tables`);
      return Promise.all((res?.list ?? []).map((t) => getTable(String(t.id))));
    },

    async addField(tableId, field) {
      const [def] = normalizeFieldDefs([field]);
      await call('POST', `/api/v2/meta/tables/${encodeURIComponent(tableId)}/columns`, { body: wireColumn(def) });
      return getTable(tableId);
    },

    async createRow(tableId, values = {}, opts = {}) {
      refuseVersion(opts);
      const table = await getTable(tableId);
      const v = normalizeValues(table.fields, values);
      const byName = new Map(table.fields.map((f) => [f.name, f]));
      const body = {};
      for (const [k, val] of Object.entries(v)) if (val !== null) body[k] = toWire(byName.get(k), val);
      const res = await call('POST', `/api/v2/tables/${encodeURIComponent(tableId)}/records`, { body });
      return this.getRow(tableId, String(res.Id));
    },

    async getRow(tableId, rowId) {
      const table = await getTable(tableId);
      const raw = await call('GET', `/api/v2/tables/${encodeURIComponent(tableId)}/records/${numId(rowId)}`);
      return rowOf(table, raw);
    },

    async updateRow(tableId, rowId, patch, opts = {}) {
      refuseVersion(opts);
      const table = await getTable(tableId);
      const v = normalizeValues(table.fields, patch);
      const current = await this.getRow(tableId, rowId);
      const changes = diffValues(table.fields, current.values, { ...current.values, ...v });
      if (changes.length === 0) return current;
      const byName = new Map(table.fields.map((f) => [f.name, f]));
      const body = { Id: numId(rowId) };
      for (const [k, val] of Object.entries(v)) body[k] = toWire(byName.get(k), val);
      await call('PATCH', `/api/v2/tables/${encodeURIComponent(tableId)}/records`, { body: [body] });
      return this.getRow(tableId, rowId);
    },

    async deleteRow(tableId, rowId, opts = {}) {
      refuseVersion(opts);
      await this.getRow(tableId, rowId); // surface not_found consistently
      await call('DELETE', `/api/v2/tables/${encodeURIComponent(tableId)}/records`, { body: [{ Id: numId(rowId) }] });
    },

    async listRows(tableId, q = {}) {
      const table = await getTable(tableId);
      return queryRows(table, await allRows(table), q);
    },

    async auditTrail() {
      throw unsupported('audit');
    },

    async exportCsv(tableId) {
      const table = await getTable(tableId);
      return rowsToCsv(table, await allRows(table));
    },
  };
}

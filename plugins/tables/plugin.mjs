// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * tables-native: Commons's own tables/v1 provider on the deployment's Postgres.
 *
 * Usage:
 *   const plugin = createTablesPlugin({ query: (sql, params) => pool.query(sql, params) });
 *   await plugin.tables.createTable({ name: 'Members', fields: [...] });
 *
 * Schema: migrations/001_commons_tables.sql (schema `commons_tables`).
 */

import { randomUUID } from 'node:crypto';
import {
  INTERFACE_ID,
  TablesError,
  diffValues,
  normalizeFieldDef,
  normalizeFieldDefs,
  normalizeValues,
  queryRows,
  rowsToCsv,
} from './interface.mjs';
import { SQL } from './store.mjs';

const PLUGIN_ID = 'tables-native';
const MAX_CAS_RETRIES = 3;

export const SOVEREIGNTY = Object.freeze({
  runsOn: 'self-hosted',
  upstream: null,
  dataLocation: 'deployment-postgres (schema commons_tables)',
  externalServices: Object.freeze([]),
  exitPath: 'pg_dump --schema=commons_tables, or CSV export per table (exportCsv); no proprietary format',
});

const iso = (v) => (v instanceof Date ? v.toISOString() : String(v));
const isUnique = (e) => e && (e.code === '23505' || /unique/i.test(String(e.message)));

export function createTablesPlugin(config = {}) {
  const query = config.query;
  if (typeof query !== 'function') throw new TypeError('createTablesPlugin requires config.query(sql, params)');
  const run = async (sql, params) => (await query(sql, params))?.rows ?? [];

  function rowOf(table, r) {
    const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data ?? {};
    const values = {};
    for (const f of table.fields) values[f.name] = data[f.name] ?? null;
    return {
      id: r.id,
      version: Number(r.version),
      values,
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    };
  }

  function tableOf(t, fieldRows) {
    return {
      id: t.id,
      name: t.name,
      createdAt: iso(t.created_at),
      fields: fieldRows.map((f) => ({
        name: f.name,
        type: f.type,
        options: typeof f.options === 'string' ? JSON.parse(f.options) : f.options ?? {},
      })),
    };
  }

  async function getTable(tableId) {
    const [t] = await run(SQL.selectTable, [tableId]);
    if (!t) throw new TablesError('not_found', `table "${tableId}" not found`);
    return tableOf(t, await run(SQL.selectFieldsOf, [tableId]));
  }

  async function checkLinkTarget(def, ownId) {
    if (def.type !== 'link-to-row' || def.options.table === ownId) return;
    const [t] = await run(SQL.selectTable, [def.options.table]);
    if (!t) throw new TablesError('validation', `field "${def.name}": link target table "${def.options.table}" does not exist`);
  }

  async function checkLinks(table, values) {
    for (const f of table.fields) {
      if (f.type !== 'link-to-row' || !Array.isArray(values[f.name])) continue;
      for (const id of values[f.name]) {
        const [r] = await run(SQL.selectRecord, [f.options.table, id]);
        if (!r) throw new TablesError('validation', `field "${f.name}": row "${id}" does not exist in "${f.options.table}"`);
      }
    }
  }

  const toData = (values) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
  const actorOf = (opts) => {
    const a = opts?.actor ?? 'system';
    if (typeof a !== 'string' || !a) throw new TablesError('validation', 'actor must be a non-empty string');
    return a;
  };

  const tables = {
    async capabilities() {
      return { audit: true, optimisticConcurrency: true, linkToRow: true, callerIds: true, unsupported: {} };
    },

    async createTable({ id, name, fields } = {}) {
      if (typeof name !== 'string' || !name.trim()) throw new TablesError('validation', 'table name is required');
      const defs = normalizeFieldDefs(fields ?? []);
      const tableId = id ?? randomUUID();
      if (typeof tableId !== 'string' || !tableId) throw new TablesError('validation', 'table id must be a non-empty string');
      for (const d of defs) await checkLinkTarget(d, tableId);
      try {
        await run(SQL.insertTable, [tableId, name.trim(), JSON.stringify(defs.map((d, ord) => ({ ...d, ord })))]);
      } catch (e) {
        if (isUnique(e)) throw new TablesError('conflict', `table id or name already exists: "${name}"`);
        throw e;
      }
      return getTable(tableId);
    },

    getTable,

    async listTables() {
      const [ts, fs] = await Promise.all([run(SQL.selectTables, []), run(SQL.selectFields, [])]);
      return ts.map((t) => tableOf(t, fs.filter((f) => f.table_id === t.id)));
    },

    async addField(tableId, field) {
      await getTable(tableId);
      const def = normalizeFieldDef(field);
      await checkLinkTarget(def, tableId);
      try {
        await run(SQL.insertField, [tableId, def.name, def.type, JSON.stringify(def.options)]);
      } catch (e) {
        if (isUnique(e)) throw new TablesError('validation', `field "${def.name}" already exists`);
        throw e;
      }
      return getTable(tableId);
    },

    async createRow(tableId, values = {}, opts = {}) {
      const table = await getTable(tableId);
      const v = normalizeValues(table.fields, values);
      await checkLinks(table, v);
      const rowId = opts.id ?? randomUUID();
      if (typeof rowId !== 'string' || !rowId) throw new TablesError('validation', 'row id must be a non-empty string');
      const data = toData(v);
      const changes = diffValues(table.fields, {}, data);
      try {
        const [r] = await run(SQL.insertRecord, [tableId, rowId, JSON.stringify(data), actorOf(opts), JSON.stringify(changes)]);
        return rowOf(table, r);
      } catch (e) {
        if (isUnique(e)) throw new TablesError('conflict', `row "${rowId}" already exists`);
        throw e;
      }
    },

    async getRow(tableId, rowId) {
      const table = await getTable(tableId);
      const [r] = await run(SQL.selectRecord, [tableId, rowId]);
      if (!r) throw new TablesError('not_found', `row "${rowId}" not found in "${tableId}"`);
      return rowOf(table, r);
    },

    async updateRow(tableId, rowId, patch, opts = {}) {
      const table = await getTable(tableId);
      const v = normalizeValues(table.fields, patch);
      await checkLinks(table, v);
      const actor = actorOf(opts);
      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
        const [cur] = await run(SQL.selectRecord, [tableId, rowId]);
        if (!cur) throw new TablesError('not_found', `row "${rowId}" not found in "${tableId}"`);
        const current = rowOf(table, cur);
        if (opts.expectedVersion !== undefined && opts.expectedVersion !== current.version) {
          throw new TablesError('conflict', `row "${rowId}" is at version ${current.version}, expected ${opts.expectedVersion}`, {
            currentVersion: current.version,
          });
        }
        const next = toData({ ...current.values, ...v });
        const changes = diffValues(table.fields, current.values, { ...current.values, ...v });
        if (changes.length === 0) return current; // no-op: no version bump, no audit entry
        const [r] = await run(SQL.updateRecord, [tableId, rowId, JSON.stringify(next), current.version, actor, JSON.stringify(changes)]);
        if (r) return rowOf(table, r);
        if (opts.expectedVersion !== undefined) {
          throw new TablesError('conflict', `row "${rowId}" changed concurrently`);
        }
      }
      throw new TablesError('conflict', `row "${rowId}" kept changing; gave up after ${MAX_CAS_RETRIES} attempts`);
    },

    async deleteRow(tableId, rowId, opts = {}) {
      const table = await getTable(tableId);
      const actor = actorOf(opts);
      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
        const [cur] = await run(SQL.selectRecord, [tableId, rowId]);
        if (!cur) throw new TablesError('not_found', `row "${rowId}" not found in "${tableId}"`);
        const current = rowOf(table, cur);
        if (opts.expectedVersion !== undefined && opts.expectedVersion !== current.version) {
          throw new TablesError('conflict', `row "${rowId}" is at version ${current.version}, expected ${opts.expectedVersion}`, {
            currentVersion: current.version,
          });
        }
        const changes = diffValues(table.fields, current.values, {});
        const [d] = await run(SQL.deleteRecord, [tableId, rowId, current.version, actor, JSON.stringify(changes)]);
        if (d) return;
        if (opts.expectedVersion !== undefined) throw new TablesError('conflict', `row "${rowId}" changed concurrently`);
      }
      throw new TablesError('conflict', `row "${rowId}" kept changing; gave up after ${MAX_CAS_RETRIES} attempts`);
    },

    async listRows(tableId, q = {}) {
      const table = await getTable(tableId);
      const rows = (await run(SQL.selectRecords, [tableId])).map((r) => rowOf(table, r));
      return queryRows(table, rows, q);
    },

    async auditTrail(tableId, rowId) {
      await getTable(tableId);
      const rows = await run(SQL.selectAudit, [tableId, rowId]);
      return rows.map((a) => ({
        version: Number(a.version),
        action: a.action,
        actor: a.actor,
        at: iso(a.at),
        changes: typeof a.changes === 'string' ? JSON.parse(a.changes) : a.changes,
      }));
    },

    async exportCsv(tableId) {
      const table = await getTable(tableId);
      const rows = (await run(SQL.selectRecords, [tableId])).map((r) => rowOf(table, r));
      return rowsToCsv(table, rows);
    },
  };

  return {
    id: PLUGIN_ID,
    contractVersion: 2,
    capabilities: ['cap-tables-read', 'cap-tables-edit'],
    provides: [{ interface: INTERFACE_ID, kind: 'bespoke' }],
    sovereignty: SOVEREIGNTY,
    tables,

    async health() {
      const checkedAt = new Date().toISOString();
      let probe;
      try {
        const rows = await run(SQL.ping, []);
        probe = rows.length ? { name: 'postgres', status: 'ok' } : { name: 'postgres', status: 'unknown', message: 'no result' };
      } catch (error) {
        probe = { name: 'postgres', status: 'down', message: String(error?.message ?? error) };
      }
      return {
        pluginId: PLUGIN_ID,
        status: probe.status,
        probes: [probe],
        total: 1,
        summary: `${probe.name}: ${probe.status}`,
        checkedAt,
      };
    },
  };
}

export default createTablesPlugin;

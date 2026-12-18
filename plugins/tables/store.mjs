// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Storage for the native tables provider.
 *
 * The provider talks to Postgres only through an injected
 * `query(sql, params) -> { rows }` (the shape apps/api's pool uses). Every
 * statement is a constant in SQL below; no SQL is built from user input, and
 * every write that must be atomic is one statement (CTE), because the query
 * function gives us no transaction.
 *
 * `createMemoryQuery()` is a test double that executes exactly those constant
 * statements against Maps. It proves the provider logic, not the SQL text:
 * the SQL is checked separately against a real Postgres (see the test notes).
 */

const S = 'commons_tables';

export const SQL = Object.freeze({
  ping: 'SELECT 1 AS ok',

  insertTable: `
WITH t AS (
  INSERT INTO ${S}.tables (id, name) VALUES ($1, $2) RETURNING id, name, created_at
), f AS (
  INSERT INTO ${S}.fields (table_id, name, type, options, position)
  SELECT t.id, x.name, x.type, x.options, x.ord
  FROM t, jsonb_to_recordset($3::jsonb) AS x(name text, type text, options jsonb, ord int)
)
SELECT id, name, created_at FROM t`,

  selectTables: `SELECT id, name, created_at FROM ${S}.tables ORDER BY created_at, id`,
  selectTable: `SELECT id, name, created_at FROM ${S}.tables WHERE id = $1`,
  selectFields: `SELECT table_id, name, type, options, position FROM ${S}.fields ORDER BY table_id, position`,
  selectFieldsOf: `SELECT table_id, name, type, options, position FROM ${S}.fields WHERE table_id = $1 ORDER BY position`,

  insertField: `
INSERT INTO ${S}.fields (table_id, name, type, options, position)
SELECT $1, $2, $3, $4::jsonb, COALESCE(MAX(position) + 1, 0) FROM ${S}.fields WHERE table_id = $1
RETURNING name`,

  insertRecord: `
WITH ins AS (
  INSERT INTO ${S}.records (table_id, id, version, data) VALUES ($1, $2, 1, $3::jsonb)
  RETURNING table_id, id, version, data, created_at, updated_at
), aud AS (
  INSERT INTO ${S}.audit (table_id, row_id, version, action, actor, changes)
  SELECT table_id, id, version, 'create', $4, $5::jsonb FROM ins
)
SELECT id, version, data, created_at, updated_at FROM ins`,

  selectRecord: `SELECT id, version, data, created_at, updated_at FROM ${S}.records WHERE table_id = $1 AND id = $2`,
  selectRecords: `SELECT id, version, data, created_at, updated_at FROM ${S}.records WHERE table_id = $1 ORDER BY id`,

  // Compare-and-swap on version; returns no row when the version moved.
  updateRecord: `
WITH upd AS (
  UPDATE ${S}.records SET data = $3::jsonb, version = version + 1, updated_at = NOW()
  WHERE table_id = $1 AND id = $2 AND version = $4
  RETURNING table_id, id, version, data, created_at, updated_at
), aud AS (
  INSERT INTO ${S}.audit (table_id, row_id, version, action, actor, changes)
  SELECT table_id, id, version, 'update', $5, $6::jsonb FROM upd
)
SELECT id, version, data, created_at, updated_at FROM upd`,

  deleteRecord: `
WITH del AS (
  DELETE FROM ${S}.records WHERE table_id = $1 AND id = $2 AND version = $3
  RETURNING table_id, id, version, data
), aud AS (
  INSERT INTO ${S}.audit (table_id, row_id, version, action, actor, changes)
  SELECT table_id, id, version, 'delete', $4, $5::jsonb FROM del
)
SELECT id FROM del`,

  selectAudit: `SELECT seq, version, action, actor, at, changes FROM ${S}.audit WHERE table_id = $1 AND row_id = $2 ORDER BY seq`,
});

function uniqueViolation(what) {
  const e = new Error(`duplicate key value violates unique constraint (${what})`);
  e.code = '23505';
  return e;
}

function parse(v) {
  return typeof v === 'string' ? JSON.parse(v) : v;
}

/** In-memory executor for the statements in SQL. Test double only. */
export function createMemoryQuery() {
  const tables = new Map(); // id -> { id, name, created_at }
  const fields = new Map(); // table_id -> [{table_id,name,type,options,position}]
  const records = new Map(); // `${table}\u0000${id}` -> rec
  const audit = [];
  let seq = 0;
  let clock = 0;
  const now = () => new Date(Date.UTC(2027, 0, 1, 0, 0, 0, clock++)).toISOString();
  const key = (t, id) => `${t}\u0000${id}`;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const shape = (r) => clone({ id: r.id, version: r.version, data: r.data, created_at: r.created_at, updated_at: r.updated_at });

  const handlers = new Map([
    [SQL.ping, () => [{ ok: 1 }]],
    [
      SQL.insertTable,
      ([id, name, fieldsJson]) => {
        if (tables.has(id) || [...tables.values()].some((t) => t.name === name)) throw uniqueViolation('tables');
        const t = { id, name, created_at: now() };
        tables.set(id, t);
        fields.set(
          id,
          parse(fieldsJson).map((f) => ({ table_id: id, name: f.name, type: f.type, options: f.options, position: f.ord })),
        );
        return [clone(t)];
      },
    ],
    [SQL.selectTables, () => [...tables.values()].map(clone)],
    [SQL.selectTable, ([id]) => (tables.has(id) ? [clone(tables.get(id))] : [])],
    [SQL.selectFields, () => [...fields.values()].flat().map(clone)],
    [SQL.selectFieldsOf, ([id]) => clone(fields.get(id) ?? [])],
    [
      SQL.insertField,
      ([tableId, name, type, options]) => {
        const list = fields.get(tableId);
        if (!list) return [];
        if (list.some((f) => f.name === name)) throw uniqueViolation('fields');
        const position = list.length ? Math.max(...list.map((f) => f.position)) + 1 : 0;
        list.push({ table_id: tableId, name, type, options: parse(options), position });
        return [{ name }];
      },
    ],
    [
      SQL.insertRecord,
      ([t, id, data, actor, changes]) => {
        if (records.has(key(t, id))) throw uniqueViolation('records');
        const at = now();
        const rec = { id, version: 1, data: parse(data), created_at: at, updated_at: at };
        records.set(key(t, id), rec);
        audit.push({ seq: ++seq, table_id: t, row_id: id, version: 1, action: 'create', actor, at, changes: parse(changes) });
        return [shape(rec)];
      },
    ],
    [SQL.selectRecord, ([t, id]) => (records.has(key(t, id)) ? [shape(records.get(key(t, id)))] : [])],
    [
      SQL.selectRecords,
      ([t]) =>
        [...records.entries()]
          .filter(([k]) => k.startsWith(`${t}\u0000`))
          .map(([, r]) => shape(r))
          .sort((a, b) => (a.id < b.id ? -1 : 1)),
    ],
    [
      SQL.updateRecord,
      ([t, id, data, version, actor, changes]) => {
        const rec = records.get(key(t, id));
        if (!rec || rec.version !== version) return [];
        rec.data = parse(data);
        rec.version += 1;
        rec.updated_at = now();
        audit.push({ seq: ++seq, table_id: t, row_id: id, version: rec.version, action: 'update', actor, at: rec.updated_at, changes: parse(changes) });
        return [shape(rec)];
      },
    ],
    [
      SQL.deleteRecord,
      ([t, id, version, actor, changes]) => {
        const rec = records.get(key(t, id));
        if (!rec || rec.version !== version) return [];
        records.delete(key(t, id));
        audit.push({ seq: ++seq, table_id: t, row_id: id, version, action: 'delete', actor, at: now(), changes: parse(changes) });
        return [{ id }];
      },
    ],
    [
      SQL.selectAudit,
      ([t, id]) =>
        audit
          .filter((a) => a.table_id === t && a.row_id === id)
          .map((a) => clone({ seq: a.seq, version: a.version, action: a.action, actor: a.actor, at: a.at, changes: a.changes })),
    ],
  ]);

  return async function query(sql, params = []) {
    const h = handlers.get(sql);
    if (!h) throw new Error(`memory query: statement not recognised: ${String(sql).slice(0, 60)}`);
    const rows = h(params);
    return { rows, rowCount: rows.length };
  };
}

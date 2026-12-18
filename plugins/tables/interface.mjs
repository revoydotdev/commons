// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * tables/v1: structured, typed tables that a member network owns.
 *
 * A provider exposes a `tables` service with these async methods:
 *
 *   capabilities()                         -> Capabilities
 *   createTable({ id?, name, fields })     -> Table
 *   getTable(tableId)                      -> Table            (throws not_found)
 *   listTables()                           -> Table[]
 *   addField(tableId, field)               -> Table
 *   createRow(tableId, values, opts)       -> Row
 *   getRow(tableId, rowId)                 -> Row              (throws not_found)
 *   updateRow(tableId, rowId, patch, opts) -> Row
 *   deleteRow(tableId, rowId, opts)        -> void
 *   listRows(tableId, query)               -> { rows, total }
 *   auditTrail(tableId, rowId)             -> AuditEntry[]     (needs capabilities().audit)
 *   exportCsv(tableId)                     -> string
 *
 * opts: { actor?: string, expectedVersion?: number, id?: string (needs callerIds) }
 *
 * Semantics every provider must honour (see conformance.mjs):
 *  - Updates are patches. A key that is absent is left alone; a key set to
 *    `null` clears the field. Clearing must really clear (some REST clients
 *    drop null and send an empty PATCH that "succeeds").
 *  - A row that has never had a value for a field reads that field as `null`.
 *  - Values are validated against the field type; invalid input throws
 *    TablesError('validation').
 *
 * Optional behaviour is declared in `capabilities()` and the conformance suite
 * skips the matching tests, with the provider's stated reason, when a
 * capability is false. A provider must not fake a capability it lacks.
 */

export const INTERFACE_ID = 'tables/v1';

export const FIELD_TYPES = Object.freeze([
  'text',
  'longText',
  'number',
  'boolean',
  'date',
  'datetime',
  'singleSelect',
  'multiSelect',
  'email',
  'url',
  'link-to-row',
  'attachment-ref',
]);

export const FILTER_OPS = Object.freeze([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'in',
  'isNull',
  'notNull',
]);

/** @typedef {{ audit: boolean, optimisticConcurrency: boolean, linkToRow: boolean, callerIds: boolean, unsupported: Record<string,string> }} Capabilities */

export const CAPABILITY_KEYS = Object.freeze([
  'audit',
  'optimisticConcurrency',
  'linkToRow',
  'callerIds',
]);

export class TablesError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'TablesError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function bad(message, details) {
  return new TablesError('validation', message, details);
}

/** Validate and normalise a field definition. Returns a frozen copy. */
export function normalizeFieldDef(def) {
  if (!def || typeof def !== 'object') throw bad('field must be an object');
  const name = typeof def.name === 'string' ? def.name.trim() : '';
  if (!name) throw bad('field name is required');
  if (!FIELD_TYPES.includes(def.type)) {
    throw bad(`field "${name}": unknown type "${String(def.type)}"`);
  }
  const options = {};
  if (def.type === 'singleSelect' || def.type === 'multiSelect') {
    const choices = def.options?.choices;
    if (!Array.isArray(choices) || choices.length === 0 || choices.some((c) => typeof c !== 'string' || !c)) {
      throw bad(`field "${name}": select fields need options.choices, a non-empty array of strings`);
    }
    if (new Set(choices).size !== choices.length) throw bad(`field "${name}": duplicate choices`);
    options.choices = [...choices];
  }
  if (def.type === 'link-to-row') {
    const target = def.options?.table;
    if (typeof target !== 'string' || !target) {
      throw bad(`field "${name}": link-to-row needs options.table (target table id)`);
    }
    options.table = target;
  }
  return Object.freeze({ name, type: def.type, options: Object.freeze(options) });
}

export function normalizeFieldDefs(fields) {
  if (!Array.isArray(fields)) throw bad('fields must be an array');
  const out = fields.map(normalizeFieldDef);
  const seen = new Set();
  for (const f of out) {
    if (seen.has(f.name)) throw bad(`duplicate field name "${f.name}"`);
    seen.add(f.name);
  }
  return out;
}

/**
 * Validate one value against its field and return the canonical form.
 * `null` is always valid (it means "no value"). `undefined` is rejected: callers
 * must decide between "leave alone" (omit the key) and "clear" (null).
 */
export function normalizeValue(field, value) {
  if (value === undefined) throw bad(`field "${field.name}": undefined is not a value; use null to clear`);
  if (value === null) return null;
  const n = field.name;
  switch (field.type) {
    case 'text':
    case 'longText':
      if (typeof value !== 'string') throw bad(`field "${n}": expected string`);
      return value;
    case 'email':
      if (typeof value !== 'string' || !EMAIL_RE.test(value)) throw bad(`field "${n}": not an email address`);
      return value;
    case 'url': {
      if (typeof value !== 'string') throw bad(`field "${n}": expected URL string`);
      let u;
      try {
        u = new URL(value);
      } catch {
        throw bad(`field "${n}": not a URL`);
      }
      if (!/^https?:$/.test(u.protocol)) throw bad(`field "${n}": URL must be http or https`);
      return value;
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`field "${n}": expected finite number`);
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') throw bad(`field "${n}": expected boolean`);
      return value;
    case 'date': {
      if (typeof value !== 'string' || !DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
        throw bad(`field "${n}": expected YYYY-MM-DD`);
      }
      if (new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
        throw bad(`field "${n}": not a real calendar date`);
      }
      return value;
    }
    case 'datetime': {
      const ms = typeof value === 'string' ? Date.parse(value) : NaN;
      if (Number.isNaN(ms)) throw bad(`field "${n}": expected ISO 8601 datetime`);
      return new Date(ms).toISOString();
    }
    case 'singleSelect':
      if (typeof value !== 'string' || !field.options.choices.includes(value)) {
        throw bad(`field "${n}": "${String(value)}" is not one of the choices`);
      }
      return value;
    case 'multiSelect': {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !field.options.choices.includes(v))) {
        throw bad(`field "${n}": every value must be one of the choices`);
      }
      return [...new Set(value)];
    }
    case 'link-to-row':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v)) {
        throw bad(`field "${n}": expected array of row ids`);
      }
      return [...new Set(value)];
    case 'attachment-ref': {
      if (!Array.isArray(value)) throw bad(`field "${n}": expected array of { ref, name? }`);
      return value.map((a) => {
        if (!a || typeof a !== 'object' || typeof a.ref !== 'string' || !a.ref) {
          throw bad(`field "${n}": each attachment needs a string ref`);
        }
        if (a.name !== undefined && typeof a.name !== 'string') throw bad(`field "${n}": attachment name must be a string`);
        return a.name === undefined ? { ref: a.ref } : { ref: a.ref, name: a.name };
      });
    }
    default:
      throw bad(`field "${n}": unsupported type`);
  }
}

/**
 * Validate a patch/values object against a table's fields.
 * Returns only the keys that were supplied, normalised (null kept as null).
 */
export function normalizeValues(fields, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw bad('values must be an object');
  const byName = new Map(fields.map((f) => [f.name, f]));
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    const f = byName.get(k);
    if (!f) throw bad(`unknown field "${k}"`);
    out[k] = normalizeValue(f, v);
  }
  return out;
}

export function valuesEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Field-level diff between two value maps over the given fields. */
export function diffValues(fields, before, after) {
  const changes = [];
  for (const f of fields) {
    const b = before?.[f.name] ?? null;
    const a = after?.[f.name] ?? null;
    if (!valuesEqual(a, b)) changes.push({ field: f.name, before: b, after: a });
  }
  return changes;
}

function cmp(a, b) {
  if (a === b) return 0;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : 1;
  return a < b ? -1 : 1;
}

function matches(row, filter) {
  const v = row.values[filter.field] ?? null;
  const t = filter.value;
  switch (filter.op) {
    case 'eq':
      return Array.isArray(v) ? valuesEqual(v, t) : v === t;
    case 'neq':
      return Array.isArray(v) ? !valuesEqual(v, t) : v !== t;
    case 'gt':
      return v !== null && cmp(v, t) > 0;
    case 'gte':
      return v !== null && cmp(v, t) >= 0;
    case 'lt':
      return v !== null && cmp(v, t) < 0;
    case 'lte':
      return v !== null && cmp(v, t) <= 0;
    case 'contains':
      if (v === null) return false;
      if (Array.isArray(v)) return v.some((x) => (typeof x === 'string' ? x === t : x?.ref === t));
      return String(v).toLowerCase().includes(String(t).toLowerCase());
    case 'in':
      return Array.isArray(t) && t.some((x) => v === x);
    case 'isNull':
      return v === null || (Array.isArray(v) && v.length === 0);
    case 'notNull':
      return !(v === null || (Array.isArray(v) && v.length === 0));
    default:
      return false;
  }
}

/**
 * Shared filter / sort / paginate over materialised rows. Both providers use
 * it, so list semantics cannot drift between them. Fine at member-roll scale
 * (thousands of rows); a provider that outgrows it can push down in SQL.
 * Filters are ANDed. Nulls sort last in both directions. Ties break on row id.
 */
export function queryRows(table, rows, query = {}) {
  const names = new Set(table.fields.map((f) => f.name));
  const filters = query.filter ?? [];
  const sorts = query.sort ?? [];
  for (const f of filters) {
    if (!FILTER_OPS.includes(f.op)) throw bad(`unknown filter op "${f.op}"`);
    if (!names.has(f.field)) throw bad(`unknown filter field "${f.field}"`);
  }
  for (const s of sorts) {
    if (!names.has(s.field)) throw bad(`unknown sort field "${s.field}"`);
    if (s.dir !== undefined && s.dir !== 'asc' && s.dir !== 'desc') throw bad('sort dir must be asc or desc');
  }
  const limit = query.limit === undefined ? 50 : query.limit;
  const offset = query.offset === undefined ? 0 : query.offset;
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000) throw bad('limit must be an integer 0..1000');
  if (!Number.isInteger(offset) || offset < 0) throw bad('offset must be a non-negative integer');

  const kept = rows.filter((r) => filters.every((f) => matches(r, f)));
  kept.sort((x, y) => {
    for (const s of sorts) {
      const a = x.values[s.field] ?? null;
      const b = y.values[s.field] ?? null;
      if (a === null && b === null) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      const c = cmp(Array.isArray(a) ? JSON.stringify(a) : a, Array.isArray(b) ? JSON.stringify(b) : b);
      if (c !== 0) return s.dir === 'desc' ? -c : c;
    }
    return cmp(x.id, y.id);
  });
  return { rows: kept.slice(offset, offset + limit), total: kept.length };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s;
  if (Array.isArray(v)) s = v.map((x) => (typeof x === 'string' ? x : x.ref)).join('; ');
  else s = String(v);
  // Guard against spreadsheet formula injection on open.
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV: header is `id`, `version`, then field names. */
export function rowsToCsv(table, rows) {
  const head = ['id', 'version', ...table.fields.map((f) => f.name)].map(csvCell).join(',');
  const lines = rows.map((r) =>
    [r.id, r.version ?? '', ...table.fields.map((f) => r.values[f.name] ?? null)].map(csvCell).join(','),
  );
  return `${[head, ...lines].join('\r\n')}\r\n`;
}

export const TABLES_METHODS = Object.freeze([
  'capabilities',
  'createTable',
  'getTable',
  'listTables',
  'addField',
  'createRow',
  'getRow',
  'updateRow',
  'deleteRow',
  'listRows',
  'auditTrail',
  'exportCsv',
]);

export function assertTablesService(service) {
  for (const m of TABLES_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`tables/v1 service is missing ${m}()`);
  }
  return service;
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for tables/v1. Talks to whichever provider the deployment
 * resolved for the interface; it imports the interface (types, errors) and never a
 * concrete provider.
 *
 * Reads need cap-tables-read, writes need cap-tables-edit. Row ids are global
 * ("tables.row" + tableId/rowId); table ids are global ids of TablesTable.
 */
import { FILTER_OPS, INTERFACE_ID, TablesError } from './interface.mjs';
import { GatewayError } from '../../packages/gateway/src/errors.mjs';
import { decodeId } from '../../packages/gateway/src/ids.mjs';

const TABLE_PREFIX = 'tables.table';
const ROW_PREFIX = 'tables.row';
const READ = 'cap-tables-read';
const EDIT = 'cap-tables-edit';

const rowLocal = (row) => `${encodeURIComponent(row.tableId)}/${encodeURIComponent(row.id)}`;

function splitRowLocal(local) {
  const parts = String(local).split('/');
  if (parts.length !== 2) return null;
  try {
    return { tableId: decodeURIComponent(parts[0]), rowId: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

function tableIdFromGlobal(id) {
  const d = decodeId(id);
  if (!d || d.prefix !== TABLE_PREFIX) throw new GatewayError('BAD_USER_INPUT', 'Invalid table id');
  return d.localId;
}

function rowFromGlobal(id) {
  const d = decodeId(id);
  const parts = d && d.prefix === ROW_PREFIX ? splitRowLocal(d.localId) : null;
  if (!parts) throw new GatewayError('BAD_USER_INPUT', 'Invalid row id');
  return parts;
}

/** Provider errors the caller caused become safe messages; everything else stays internal. */
async function guard(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof TablesError) {
      const code = {
        validation: 'BAD_USER_INPUT',
        not_found: 'NOT_FOUND',
        conflict: 'CONFLICT',
        unsupported: 'UNSUPPORTED',
      }[error.code];
      if (code) throw new GatewayError(code, error.message);
    }
    throw error;
  }
}

const withTable = (row, tableId) => (row ? { ...row, tableId } : row);
const tableOf = (provider) => provider.tables;

export const schemaModule = {
  interface: INTERFACE_ID,

  typeDefs: /* GraphQL */ `
    enum TablesFilterOp {
      ${FILTER_OPS.join('\n      ')}
    }

    enum TablesSortDir {
      asc
      desc
    }

    input TablesFilterInput {
      field: String!
      op: TablesFilterOp!
      value: JSON
    }

    input TablesSortInput {
      field: String!
      dir: TablesSortDir
    }

    type TablesField {
      name: String!
      type: String!
      options: JSON
    }

    type TablesTable implements Node {
      id: ID!
      name: String!
      fields: [TablesField!]!
      createdAt: String
    }

    type TablesRow implements Node {
      id: ID!
      table: TablesTable!
      version: Int!
      values: JSON!
      createdAt: String
      updatedAt: String
    }

    type TablesRowPage {
      rows: [TablesRow!]!
      total: Int!
    }

    extend type Query {
      tables: [TablesTable!]!
      tablesTable(id: ID!): TablesTable
      tablesRows(
        table: ID!
        filter: [TablesFilterInput!]
        sort: [TablesSortInput!]
        limit: Int
        offset: Int
      ): TablesRowPage!
    }

    extend type Mutation {
      tablesCreateRow(table: ID!, values: JSON!): TablesRow!
      tablesUpdateRow(id: ID!, patch: JSON!, expectedVersion: Int): TablesRow!
      tablesDeleteRow(id: ID!, expectedVersion: Int): Boolean!
    }
  `,

  access: {
    'Query.tables': READ,
    'Query.tablesTable': READ,
    'Query.tablesRows': READ,
    'Mutation.tablesCreateRow': EDIT,
    'Mutation.tablesUpdateRow': EDIT,
    'Mutation.tablesDeleteRow': EDIT,
    'Node.TablesTable': READ,
    'Node.TablesRow': READ,
  },

  resolvers: ({ provider }) => {
    const svc = () => tableOf(provider);
    return {
      Query: {
        tables: () => guard(svc().listTables()),
        async tablesTable(_p, { id }) {
          try {
            return await svc().getTable(tableIdFromGlobal(id));
          } catch (error) {
            if (error instanceof TablesError && error.code === 'not_found') return null;
            return guard(Promise.reject(error));
          }
        },
        async tablesRows(_p, { table, filter, sort, limit, offset }) {
          const tableId = tableIdFromGlobal(table);
          const page = await guard(svc().listRows(tableId, {
            ...(filter ? { filter } : {}),
            ...(sort ? { sort } : {}),
            ...(limit !== undefined && limit !== null ? { limit } : {}),
            ...(offset !== undefined && offset !== null ? { offset } : {}),
          }));
          return { rows: page.rows.map((r) => withTable(r, tableId)), total: page.total };
        },
      },
      Mutation: {
        async tablesCreateRow(_p, { table, values }, ctx) {
          const tableId = tableIdFromGlobal(table);
          return withTable(await guard(svc().createRow(tableId, values, { actor: ctx.viewer.id })), tableId);
        },
        async tablesUpdateRow(_p, { id, patch, expectedVersion }, ctx) {
          const { tableId, rowId } = rowFromGlobal(id);
          const opts = { actor: ctx.viewer.id, ...(expectedVersion != null ? { expectedVersion } : {}) };
          return withTable(await guard(svc().updateRow(tableId, rowId, patch, opts)), tableId);
        },
        async tablesDeleteRow(_p, { id, expectedVersion }, ctx) {
          const { tableId, rowId } = rowFromGlobal(id);
          const opts = { actor: ctx.viewer.id, ...(expectedVersion != null ? { expectedVersion } : {}) };
          await guard(svc().deleteRow(tableId, rowId, opts));
          return true;
        },
      },
      TablesField: { options: (f) => f.options ?? {} },
      TablesRow: {
        // Rows of the same table asked for in one query share a single getTable call.
        table: (row, _a, ctx) =>
          ctx
            .loader('tables.table', (ids) => Promise.all(ids.map((i) => svc().getTable(i).catch((e) => e))))
            .load(row.tableId),
      },
    };
  },

  nodes: {
    TablesTable: {
      prefix: TABLE_PREFIX,
      async load(localId, { provider }) {
        try {
          return await tableOf(provider).getTable(localId);
        } catch (error) {
          if (error instanceof TablesError && error.code === 'not_found') return null;
          throw error;
        }
      },
    },
    TablesRow: {
      prefix: ROW_PREFIX,
      localId: rowLocal,
      async load(localId, { provider }) {
        const parts = splitRowLocal(localId);
        if (!parts) return null;
        try {
          return withTable(await tableOf(provider).getRow(parts.tableId, parts.rowId), parts.tableId);
        } catch (error) {
          if (error instanceof TablesError && error.code === 'not_found') return null;
          throw error;
        }
      },
    },
  },
};

export default schemaModule;

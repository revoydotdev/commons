// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * PostgreSQL connection pool wrapper.
 *
 * `pg` is imported lazily on the first query when a `connectionString` is
 * supplied. Tests and embedders can inject a `queryImpl(sql, params)` runner
 * so this module works with zero installed dependencies.
 */

const SELECT_ONE = 'SELECT 1';

function resolveRunner(queryImpl) {
  if (typeof queryImpl === 'function') return queryImpl;
  if (queryImpl && typeof queryImpl.query === 'function') {
    return queryImpl.query.bind(queryImpl);
  }
  return null;
}

export function createDbPool({ connectionString, queryImpl } = {}) {
  const injected = resolveRunner(queryImpl);
  const configuredUrl =
    typeof connectionString === 'string' && connectionString.trim().length > 0
      ? connectionString.trim()
      : '';

  if (queryImpl !== undefined && queryImpl !== null && !injected) {
    throw new TypeError('queryImpl must be a function or expose a query method');
  }

  let pgPool = null;
  let initPromise = null;

  function isConfigured() {
    return Boolean(injected || configuredUrl);
  }

  async function getPgPool() {
    if (pgPool) return pgPool;
    if (!configuredUrl) {
      throw new Error('PostgreSQL connectionString is not configured');
    }
    if (!initPromise) {
      initPromise = import('pg')
        .then((mod) => {
          const Pool = mod.Pool ?? mod.default?.Pool;
          if (typeof Pool !== 'function') {
            throw new Error('The pg package did not export a Pool constructor');
          }
          pgPool = new Pool({ connectionString: configuredUrl });
          return pgPool;
        })
        .catch((error) => {
          initPromise = null;
          throw error;
        });
    }
    return initPromise;
  }

  async function query(sql, params = []) {
    if (typeof sql !== 'string' || sql.trim().length === 0) {
      throw new TypeError('query(sql, params) requires a non-empty SQL string');
    }
    if (params !== undefined && !Array.isArray(params)) {
      throw new TypeError('query params must be an array');
    }
    if (injected) {
      return injected(sql, params ?? []);
    }
    const pool = await getPgPool();
    return pool.query(sql, params ?? []);
  }

  async function health() {
    if (!isConfigured()) return { status: 'unknown' };
    try {
      await query(SELECT_ONE);
      return { status: 'ok' };
    } catch {
      return { status: 'down' };
    }
  }

  async function close() {
    if (pgPool && typeof pgPool.end === 'function') {
      const pool = pgPool;
      pgPool = null;
      initPromise = null;
      await pool.end();
      return;
    }
    pgPool = null;
    initPromise = null;
  }

  return { query, health, close };
}

export default createDbPool;

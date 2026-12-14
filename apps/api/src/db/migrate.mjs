// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Plinth contributors

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(
  new URL('../../migrations', import.meta.url),
);

const CREATE_MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

/**
 * Apply every unapplied `.sql` migration in `migrationsDir`, in lexical order,
 * and record its filename in `schema_migrations`. Safe to run repeatedly.
 */
export async function runMigrations(pool, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('runMigrations requires a pool with a query method');
  }
  if (typeof migrationsDir !== 'string' || migrationsDir.trim().length === 0) {
    throw new TypeError('migrationsDir must be a non-empty path');
  }

  await pool.query(CREATE_MIGRATIONS_TABLE, []);

  const appliedResult = await pool.query(
    'SELECT filename FROM schema_migrations ORDER BY filename',
    [],
  );
  const appliedRows = Array.isArray(appliedResult?.rows) ? appliedResult.rows : [];
  const alreadyApplied = new Set(
    appliedRows.map((row) => row.filename).filter((name) => typeof name === 'string'),
  );

  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort();

  const applied = [];
  const skipped = [];

  for (const filename of files) {
    if (alreadyApplied.has(filename)) {
      skipped.push(filename);
      continue;
    }
    const sql = await readFile(join(migrationsDir, filename), 'utf8');
    await pool.query(sql, []);
    await pool.query(
      'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
      [filename],
    );
    alreadyApplied.add(filename);
    applied.push(filename);
  }

  return { applied, skipped };
}

export default runMigrations;

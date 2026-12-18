// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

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

/**
 * Migration directories contributed by plugins, keyed by the plugin id that must be enabled for
 * the directory to apply. File names are unique across directories, so one schema_migrations
 * table covers all of them. The SQL stays in the plugin; it is not copied here.
 */
export const PLUGIN_MIGRATION_DIRS = Object.freeze({
  'tables-native': fileURLToPath(new URL('../../../../plugins/tables/migrations', import.meta.url)),
});

/** Apply the baseline migrations, then those of each enabled plugin that ships any. */
export async function runAllMigrations(pool, { enabledPlugins = [], baseDir = DEFAULT_MIGRATIONS_DIR } = {}) {
  const result = { applied: [], skipped: [] };
  const dirs = [baseDir];
  for (const id of enabledPlugins) {
    if (PLUGIN_MIGRATION_DIRS[id]) dirs.push(PLUGIN_MIGRATION_DIRS[id]);
  }
  for (const dir of dirs) {
    const r = await runMigrations(pool, dir);
    result.applied.push(...r.applied);
    result.skipped.push(...r.skipped);
  }
  return result;
}

export default runMigrations;

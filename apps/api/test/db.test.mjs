// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDbPool } from '../src/db/pool.mjs';
import { runMigrations } from '../src/db/migrate.mjs';
import { createRepositories } from '../src/db/repositories.mjs';

test('pool health is unknown when unconfigured', async () => {
  const pool = createDbPool();
  assert.deepEqual(await pool.health(), { status: 'unknown' });
  await assert.rejects(() => pool.query('SELECT 1'), /not configured/i);
  await pool.close();
});

test('pool health is ok when SELECT 1 succeeds through injected query runner', async () => {
  const calls = [];
  const pool = createDbPool({
    queryImpl: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ '?column?': 1 }] };
    },
  });

  assert.deepEqual(await pool.health(), { status: 'ok' });
  assert.deepEqual(calls, [{ sql: 'SELECT 1', params: [] }]);

  const result = await pool.query('SELECT $1 AS value', ['example']);
  assert.equal(result.rows[0]['?column?'], 1);
  assert.deepEqual(calls[1], { sql: 'SELECT $1 AS value', params: ['example'] });

  await assert.rejects(() => pool.query('   '), TypeError);
  await assert.rejects(() => pool.query('SELECT 1', 'nope'), TypeError);
  await pool.close();
});

test('pool health is down when the query runner throws', async () => {
  const pool = createDbPool({
    queryImpl: async () => {
      throw new Error('connection refused');
    },
  });

  assert.deepEqual(await pool.health(), { status: 'down' });
  await pool.close();
});

test('pool accepts a query-runner object and rejects invalid runners', async () => {
  const pool = createDbPool({
    queryImpl: {
      async query(sql, params) {
        assert.equal(sql, 'SELECT 1');
        assert.deepEqual(params, []);
        return { rows: [] };
      },
    },
  });
  assert.deepEqual(await pool.health(), { status: 'ok' });
  assert.throws(() => createDbPool({ queryImpl: 42 }), TypeError);
});

test('migration runner applies sorted SQL files once and records filenames', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'commons-migrations-'));
  try {
    await writeFile(join(dir, '002_second.sql'), 'SELECT 2;\n', 'utf8');
    await writeFile(join(dir, '001_first.sql'), 'SELECT 1;\n', 'utf8');
    await writeFile(join(dir, 'README.md'), 'ignored\n', 'utf8');

    const applied = new Set();
    const executed = [];
    const pool = {
      async query(sql, params = []) {
        executed.push({ sql, params });
        if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) {
          return { rows: [] };
        }
        if (sql.startsWith('SELECT filename FROM schema_migrations')) {
          return { rows: [...applied].sort().map((filename) => ({ filename })) };
        }
        if (sql.startsWith('INSERT INTO schema_migrations')) {
          applied.add(params[0]);
          return { rows: [] };
        }
        return { rows: [] };
      },
    };

    const first = await runMigrations(pool, dir);
    assert.deepEqual(first, {
      applied: ['001_first.sql', '002_second.sql'],
      skipped: [],
    });
    assert.deepEqual(
      executed
        .filter((entry) => entry.sql === 'SELECT 1;\n' || entry.sql === 'SELECT 2;\n')
        .map((entry) => entry.sql),
      ['SELECT 1;\n', 'SELECT 2;\n'],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('migration runner is idempotent on a second run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'commons-migrations-'));
  try {
    await writeFile(join(dir, '001_first.sql'), 'SELECT 1;\n', 'utf8');
    await writeFile(join(dir, '002_second.sql'), 'SELECT 2;\n', 'utf8');

    const applied = new Set();
    let migrationRuns = 0;
    const pool = {
      async query(sql, params = []) {
        if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) {
          return { rows: [] };
        }
        if (sql.startsWith('SELECT filename FROM schema_migrations')) {
          return {
            rows: [...applied].sort().map((filename) => ({ filename })),
          };
        }
        if (sql.startsWith('INSERT INTO schema_migrations')) {
          applied.add(params[0]);
          return { rows: [] };
        }
        migrationRuns += 1;
        return { rows: [] };
      },
    };

    await runMigrations(pool, dir);
    assert.equal(migrationRuns, 2);

    const second = await runMigrations(pool, dir);
    assert.deepEqual(second, {
      applied: [],
      skipped: ['001_first.sql', '002_second.sql'],
    });
    assert.equal(migrationRuns, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function createMockPool(handler) {
  const calls = [];
  return {
    calls,
    pool: {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (handler) return handler(sql, params);
        return { rows: [{ id: 'row-1' }] };
      },
    },
  };
}

test('membership repository uses parameterized SQL', async () => {
  const { pool, calls } = createMockPool();
  const repos = createRepositories(pool);

  const hostileEmail = "user@example.org'); DROP TABLE memberships; --";
  await repos.memberships.create({
    id: 'member-1',
    email: hostileEmail,
    username: 'example-user',
    displayName: 'Example Member',
  });

  const [insert] = calls;
  assert.match(insert.sql, /INSERT INTO memberships/);
  assert.ok(insert.sql.includes('VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'));
  assert.equal(insert.params[0], 'member-1');
  assert.equal(insert.params[1], hostileEmail);
  assert.equal(insert.sql.includes(hostileEmail), false);

  await repos.memberships.findByEmail('user@example.org');
  assert.deepEqual(calls[1].params, ['user@example.org']);
  assert.match(calls[1].sql, /WHERE email = \$1/);

  await repos.memberships.updateStatus('member-1', 'suspended');
  assert.deepEqual(calls[2].params, ['member-1', 'suspended', null]);

  await repos.memberships.saveProfile({
    username: 'example-user',
    displayName: 'Example Member',
    publicFields: { website: 'https://example.org' },
  });
  assert.match(calls[3].sql, /INSERT INTO member_profiles/);
  assert.equal(calls[3].params[4], '{"website":"https://example.org"}');
});

test('cms block repository handles upsert, draft, publish and revisions', async () => {
  const { pool, calls } = createMockPool((sql) => {
    if (sql.startsWith('UPDATE site_content_blocks')) {
      return { rows: [{ key: 'home.hero', live_html: '<p>Draft</p>' }] };
    }
    return { rows: [{ key: 'home.hero' }] };
  });
  const repos = createRepositories(pool);

  await repos.cmsBlocks.upsert({
    key: 'home.hero',
    pageSlug: 'home',
    liveHtml: '<p>Old</p>',
    draftHtml: '<p>Draft</p>',
    updatedBy: 'example-user',
  });
  assert.match(calls[0].sql, /ON CONFLICT \(key\) DO UPDATE/);
  assert.deepEqual(calls[0].params, [
    'home.hero',
    'home',
    '<p>Old</p>',
    '<p>Draft</p>',
    'example-user',
  ]);

  await repos.cmsBlocks.saveDraft('home.hero', '<p>New draft</p>', 'example-user');
  assert.match(calls[1].sql, /SET draft_html = \$2/);
  assert.deepEqual(calls[1].params, ['home.hero', '<p>New draft</p>', 'example-user']);

  const published = await repos.cmsBlocks.publish('home.hero', 'example-user');
  assert.equal(published.block.live_html, '<p>Draft</p>');
  assert.equal(published.revision.key, 'home.hero');
  assert.match(calls[2].sql, /SET live_html = draft_html/);
  assert.match(calls[3].sql, /INSERT INTO site_content_revisions/);
  assert.deepEqual(calls[3].params, ['home.hero', '<p>Draft</p>', 'example-user']);
});

test('durable job repository parameterizes payloads and leases', async () => {
  const { pool, calls } = createMockPool();
  const repos = createRepositories(pool);

  await repos.durableJobs.enqueue({
    id: 'job-1',
    type: 'webmail.reply',
    payload: { token: 'thread-token' },
    maxAttempts: 5,
  });
  assert.match(calls[0].sql, /INSERT INTO durable_jobs/);
  assert.equal(calls[0].params[2], '{"token":"thread-token"}');
  assert.equal(calls[0].params[4], 5);

  await repos.durableJobs.leaseNext({ owner: 'worker-a', leaseMs: 15000 });
  assert.match(calls[1].sql, /FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(calls[1].params, ['worker-a', 15000]);

  await repos.durableJobs.complete('job-1', 'worker-a');
  assert.deepEqual(calls[2].params, ['job-1', 'worker-a']);

  await repos.durableJobs.fail('job-1', new Error('boom'), { owner: 'worker-a' });
  assert.match(calls[3].sql, /dead_letter/);
  assert.deepEqual(calls[3].params, ['job-1', 'boom', 'worker-a']);
});

test('audit log repository uses idempotency keys and parameters', async () => {
  const { pool, calls } = createMockPool((sql) =>
    sql.startsWith('INSERT INTO audit_log') ? { rows: [] } : { rows: [] },
  );
  const repos = createRepositories(pool);

  const appended = await repos.auditLog.append({
    idempotencyKey: 'cmd-123',
    commandType: 'cms.publish',
    actor: 'example-user',
    payload: { key: 'home.hero' },
  });
  assert.equal(appended, null);
  assert.match(calls[0].sql, /ON CONFLICT \(idempotency_key\) DO NOTHING/);
  assert.deepEqual(calls[0].params, [
    'cmd-123',
    'cms.publish',
    'example-user',
    '{"key":"home.hero"}',
  ]);

  await repos.auditLog.list({ commandType: 'cms.publish', limit: 10 });
  assert.deepEqual(calls[1].params, ['cms.publish', null, 10, 0]);
});

test('webmail repository covers inbox messages and relay threads', async () => {
  const { pool, calls } = createMockPool();
  const repos = createRepositories(pool);

  await repos.webmail.insertInboxMessage({
    id: 'mail-1',
    mailbox: 'inbox@example.org',
    sender: 'sender@example.org',
    subject: 'Hello',
    bodyText: 'Body text',
  });
  assert.match(calls[0].sql, /INSERT INTO email_inbox/);
  assert.deepEqual(calls[0].params, [
    'mail-1',
    'inbox@example.org',
    'sender@example.org',
    'Hello',
    'Body text',
    null,
  ]);

  await repos.webmail.listInbox('inbox@example.org', { limit: 25, offset: 5 });
  assert.deepEqual(calls[1].params, ['inbox@example.org', 25, 5]);

  await repos.webmail.createThread({
    token: 'token-1',
    inboxId: 'mail-1',
    mailbox: 'inbox@example.org',
  });
  assert.match(calls[2].sql, /INSERT INTO email_relay_threads/);
  assert.deepEqual(calls[2].params, ['token-1', 'mail-1', 'inbox@example.org']);

  await repos.webmail.getThread('token-1');
  assert.match(calls[3].sql, /JOIN email_inbox/);
  assert.deepEqual(calls[3].params, ['token-1']);
});

test('runAllMigrations adds the tables-native migration only when that plugin is enabled', async () => {
  const { runAllMigrations } = await import('../src/db/migrate.mjs');
  const run = async (enabledPlugins) => {
    const executed = [];
    const pool = {
      async query(sql) {
        executed.push(sql);
        return { rows: [] };
      },
    };
    const result = await runAllMigrations(pool, { enabledPlugins });
    return { result, executed };
  };
  const without = await run([]);
  assert.ok(!without.result.applied.includes('001_commons_tables.sql'));
  const withTables = await run(['tables-native']);
  assert.ok(withTables.result.applied.includes('001_commons_tables.sql'));
  assert.ok(withTables.executed.some((sql) => /commons_tables\.records/.test(sql)));
});

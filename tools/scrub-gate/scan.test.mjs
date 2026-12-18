// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCAN_SCRIPT = fileURLToPath(new URL('./scan.mjs', import.meta.url));
const FORBIDDEN_PATTERN = 'SYNTHETIC_FORBIDDEN_[A-Z]+';
const FORBIDDEN_TOKEN = 'SYNTHETIC_FORBIDDEN_VALUE';

function runScan(target, patternsFile) {
  return spawnSync(
    process.execPath,
    [SCAN_SCRIPT, target, '--patterns', patternsFile],
    { encoding: 'utf8' },
  );
}

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'commons-scrub-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('clean directory passes with exit code 0', async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, 'target');
    const patterns = path.join(dir, 'patterns.txt');
    await mkdir(target);
    await writeFile(patterns, `${FORBIDDEN_PATTERN}\n`);
    await writeFile(path.join(target, 'clean.txt'), 'ordinary project content\n');

    const result = runScan(target, patterns);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
  });
});

test('filename match fails with exit code 1', async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, 'target');
    const patterns = path.join(dir, 'patterns.txt');
    await mkdir(target);
    await writeFile(patterns, `${FORBIDDEN_PATTERN}\n`);
    await writeFile(path.join(target, 'SYNTHETIC_FORBIDDEN_NAME.txt'), 'ordinary content\n');

    const result = runScan(target, patterns);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), `SYNTHETIC_FORBIDDEN_NAME.txt:0: ${FORBIDDEN_PATTERN}`);
  });
});

test('content match fails with exit code 1 and reports line number', async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, 'target');
    const patterns = path.join(dir, 'patterns.txt');
    await mkdir(target);
    await writeFile(patterns, `${FORBIDDEN_PATTERN}\n`);
    await writeFile(path.join(target, 'notes.txt'), `first line\n${FORBIDDEN_TOKEN}\nlast line\n`);

    const result = runScan(target, patterns);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), `notes.txt:2: ${FORBIDDEN_PATTERN}`);
  });
});

test('comment and blank lines in patterns file are ignored', async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, 'target');
    const patterns = path.join(dir, 'patterns.txt');
    await mkdir(target);
    await writeFile(
      patterns,
      `# leading comment\n\n   # indented comment\n\n${FORBIDDEN_PATTERN}\n`,
    );
    await writeFile(path.join(target, 'mixed.txt'), `# leading comment\n${FORBIDDEN_TOKEN}\n`);

    const result = runScan(target, patterns);
    assert.equal(result.status, 1);
    const lines = result.stdout.trim().split('\n');
    assert.deepEqual(lines, [`mixed.txt:2: ${FORBIDDEN_PATTERN}`]);
  });
});

test('self-test verifies planted token trips the gate', () => {
  const result = spawnSync(process.execPath, [SCAN_SCRIPT, '--self-test'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /scrub-gate self-test passed/);
});

// --- public pattern set, allowlist, and history mode ---

const cleanEnv = { ...process.env };
delete cleanEnv.SCRUB_FORBIDDEN_FILE;
delete cleanEnv.SCRUB_FORBIDDEN_PATTERNS;
delete cleanEnv.GITHUB_ACTIONS;

function run(args, env = cleanEnv, cwd = undefined) {
  return spawnSync(process.execPath, [SCAN_SCRIPT, ...args], { encoding: 'utf8', env, cwd });
}

// Built from fragments so this file does not contain the literal shapes.
const PLANTED = {
  'aws.txt': `key = ${'AKIA'}${'ABCDEFGHIJKLMNOP'}\n`,
  'gh.txt': `t = ${'ghp_'}${'a'.repeat(36)}\n`,
  'pem.txt': `${'-----BEGIN RSA PRIV'}${'ATE KEY-----'}\n`,
  'ip.txt': `host ${'192.168'}.1.20\n`,
  'url.txt': `db ${'postgres://'}app:${'hunter2hunter2'}@db.internal.example\n`,
  'env.txt': `${'API_'}${'TOKEN'}=abcdefghijklmnop1234\n`,
  'sk.txt': `${'sk-'}${'proj-'}${'a'.repeat(30)}\n`,
};

test('public set runs with no private pattern file and flags planted secrets', async () => {
  await withTempDir(async (dir) => {
    for (const [name, body] of Object.entries(PLANTED)) await writeFile(path.join(dir, name), body);
    const result = run([dir]);
    assert.equal(result.status, 1, result.stdout);
    for (const name of Object.keys(PLANTED)) {
      assert.ok(result.stdout.includes(`${name}:`), `${name} not flagged: ${result.stdout}`);
    }
    assert.match(result.stderr, /private set not configured/);
  });
});

test('public set passes on benign content and placeholders', async () => {
  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, 'ok.txt'),
      'host 203.0.113.7\nurl postgres://user:${PASSWORD}@db\nTOKEN=${TOKEN}\nversion 10.0 and 1.2.3.4\n',
    );
    await writeFile(path.join(dir, '.env.example'), 'X=1\n');
    const result = run([dir]);
    assert.equal(result.status, 0, result.stdout);
  });
});

test('a committed .env file is flagged by name only, mentions in text are not', async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'notes.md'), 'copy .env.example to .env first\n');
    assert.equal(run([dir]).status, 0);
    await writeFile(path.join(dir, '.env'), 'A=1\n');
    const result = run([dir]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^\.env:0:/m);
  });
});

test('SCRUB_FORBIDDEN_PATTERNS adds a private set on top of the public one', async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'a.txt'), `${FORBIDDEN_TOKEN}\n`);
    const env = { ...cleanEnv, SCRUB_FORBIDDEN_PATTERNS: `${FORBIDDEN_PATTERN}\n` };
    const result = run([dir], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /private set \(1\)/);
  });
});

test('private pattern text is redacted with --redact', async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'a.txt'), `${FORBIDDEN_TOKEN}\n`);
    const result = run([dir, '--redact'], { ...cleanEnv, SCRUB_FORBIDDEN_PATTERNS: FORBIDDEN_PATTERN });
    assert.equal(result.status, 1);
    assert.ok(!result.stdout.includes(FORBIDDEN_PATTERN));
    assert.match(result.stdout, /private-pattern-1/);
  });
});

test('allowlist entries require a reason', async () => {
  const { parseAllowlist } = await import('./scan.mjs');
  assert.throws(() => parseAllowlist('some/path\n'), /expected/);
  assert.throws(() => parseAllowlist('some/path |  \n'), /expected/);
  const [entry] = parseAllowlist('a/**/x.env | reason here\n');
  assert.ok(entry.regex.test('a/b/c/x.env'));
  assert.ok(!entry.regex.test('b/a/x.env'));
});

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

async function makeRepo(dir) {
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'Test Author');
  git(dir, 'config', 'user.email', 'author@example.org');
}

test('--history passes on a clean repo', async () => {
  await withTempDir(async (dir) => {
    await makeRepo(dir);
    await writeFile(path.join(dir, 'a.txt'), 'hello\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'add a');
    const result = run(['--history', dir]);
    assert.equal(result.status, 0, result.stdout);
  });
});

test('--history flags commit messages, identities, and file names, even on other branches', async () => {
  await withTempDir(async (dir) => {
    await makeRepo(dir);
    await writeFile(path.join(dir, 'a.txt'), 'hello\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', `fix connection to ${'192.168'}.4.5`);
    git(dir, 'checkout', '-qb', 'side');
    await writeFile(path.join(dir, 'server.pem'), 'x\n');
    git(dir, 'add', '.');
    git(dir, '-c', 'user.name=Leaky Person', '-c', 'user.email=leaky@example.org', 'commit', '-qm', 'add key');
    git(dir, 'rm', '-q', 'server.pem');
    git(dir, 'commit', '-qm', 'remove key');
    git(dir, 'checkout', '-q', '-');

    const publicRun = run(['--history', dir]);
    assert.equal(publicRun.status, 1);
    assert.match(publicRun.stdout, /:message: /);
    assert.match(publicRun.stdout, /:file server\.pem: /);

    const patterns = path.join(dir, '..', `p-${path.basename(dir)}.txt`);
    await writeFile(patterns, 'Leaky Person\nleaky@example\\.org\n');
    try {
      const privateRun = run(['--history', dir, '--patterns', patterns]);
      assert.match(privateRun.stdout, /:author-name: Leaky Person/);
      assert.match(privateRun.stdout, /:author-email: leaky@example/);
      assert.match(privateRun.stdout, /:committer-name: Leaky Person/);
    } finally {
      await rm(patterns, { force: true });
    }
  });
});

test('--history reports a usage error outside a git repository', async () => {
  await withTempDir(async (dir) => {
    const result = run(['--history', dir]);
    assert.equal(result.status, 2);
  });
});

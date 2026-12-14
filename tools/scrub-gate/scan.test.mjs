// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Plinth contributors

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
  const dir = await mkdtemp(path.join(tmpdir(), 'plinth-scrub-test-'));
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

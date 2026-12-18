// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discoverTests } from './run-tests.mjs';

test('discovers nested *.test.mjs and skips dependency and build dirs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'commons-rt-'));
  try {
    for (const f of ['a/x.test.mjs', 'b/c/y.test.mjs', 'node_modules/z/q.test.mjs', 'dist/d.test.mjs', 'build/e.test.mjs', 'a/not-a-test.mjs']) {
      await mkdir(path.dirname(path.join(dir, f)), { recursive: true });
      await writeFile(path.join(dir, f), '');
    }
    assert.deepEqual(await discoverTests(dir), ['a/x.test.mjs', 'b/c/y.test.mjs']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

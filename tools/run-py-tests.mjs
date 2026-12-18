#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

// Runs `python3 -m unittest discover` in every plugins/*/ and installer/
// directory that contains test_*.py (searched recursively; the discovery start dir is the
// directory holding the tests). Skips cleanly when none exist.

import { spawnSync } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build']);

async function pyTestDirs(dir) {
  const dirs = new Set();
  async function walk(d) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) await walk(path.join(d, e.name));
      } else if (e.isFile() && /^test_.*\.py$/.test(e.name)) {
        dirs.add(d);
      }
    }
  }
  await walk(dir);
  return [...dirs];
}

const pluginsDir = path.join(root, 'plugins');
let targets = [];
for (const e of await readdir(pluginsDir, { withFileTypes: true })) {
  if (e.isDirectory()) targets.push(...(await pyTestDirs(path.join(pluginsDir, e.name))));
}
// The installer is Python stdlib only and tested the same way.
const installerDir = path.join(root, 'installer');
if (await stat(installerDir).then((st) => st.isDirectory(), () => false)) {
  targets.push(...(await pyTestDirs(installerDir)));
}
targets.sort();

if (targets.length === 0) {
  console.log('test:py: no plugins/*/ or installer/ test_*.py files found, skipping');
  process.exit(0);
}
let failed = 0;
for (const dir of targets) {
  const rel = path.relative(root, dir);
  console.log(`test:py: ${rel}`);
  const r = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', dir, '-p', 'test_*.py'], {
    cwd: dir,
    stdio: 'inherit',
  });
  if (r.error) {
    console.error(`test:py: cannot run python3: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) failed += 1;
}
process.exit(failed ? 1 : 0);

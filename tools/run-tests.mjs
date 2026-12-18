#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

// Discovers every *.test.mjs under the repo (excluding dependency and build
// output) and runs them with `node --test`. New test files are picked up
// without editing package.json.
//
// Usage: node tools/run-tests.mjs [--list] [--include-quarantined] [--root <dir>] [-- <extra node --test args>]

import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXCLUDED_DIRS = new Set([
  'node_modules', 'dist', 'build', 'coverage', '.git', '.staging-input',
]);

export async function discoverTests(rootDir, suffix = '.test.mjs') {
  const found = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        found.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  }
  await walk(rootDir);
  return found;
}

export async function loadQuarantine(rootDir) {
  let text;
  try {
    text = await readFile(path.join(rootDir, 'tools', 'test-quarantine.txt'), 'utf8');
  } catch {
    return new Map();
  }
  const map = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [file, ...reason] = line.split('|');
    map.set(file.trim(), reason.join('|').trim());
  }
  return map;
}

async function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let list = false;
  let includeQuarantined = false;
  let extra = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--list') list = true;
    else if (argv[i] === '--include-quarantined') includeQuarantined = true;
    else if (argv[i] === '--root') { root = path.resolve(argv[i + 1]); i += 1; }
    else if (argv[i] === '--') { extra = argv.slice(i + 1); break; }
    else { console.error(`run-tests: unknown argument ${argv[i]}`); return 2; }
  }
  const all = await discoverTests(root);
  const quarantine = includeQuarantined ? new Map() : await loadQuarantine(root);
  const files = all.filter((f) => !quarantine.has(f));
  const skipped = all.filter((f) => quarantine.has(f));
  if (skipped.length > 0) {
    console.log(`run-tests: SKIPPING ${skipped.length} quarantined files (tools/test-quarantine.txt):`);
    for (const f of skipped) console.log(`  ${f}: ${quarantine.get(f)}`);
  }
  if (list) { console.log(files.join('\n')); return 0; }
  if (files.length === 0) { console.error('run-tests: no *.test.mjs files found'); return 2; }
  console.log(`run-tests: ${files.length} test files`);
  const result = spawnSync(process.execPath, ['--test', ...extra, ...files], {
    cwd: root,
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? '')).href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
}

#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Plinth contributors

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKIP_DIRS = new Set(['.git', 'node_modules', '.staging-input']);

const SELF_TEST_PATTERN = 'PLINTH_SCRUB_SELFTEST_TOKEN_[0-9A-F]+';
const SELF_TEST_TOKEN = 'PLINTH_SCRUB_SELFTEST_TOKEN_9F3A2C';

const USAGE = `Usage: node tools/scrub-gate/scan.mjs [target] [--patterns <file>] [--self-test]

Scans every file under target (default: .) for forbidden regex patterns.
Patterns may also be supplied by setting SCRUB_FORBIDDEN_FILE.
Blank lines and lines starting with # in the patterns file are ignored.

Options:
  --patterns <file>  Read forbidden regex patterns (one per line) from <file>
  --self-test        Verify a planted synthetic token exits 1
  -h, --help         Show this help

Exit codes: 0 clean, 1 violations found, 2 usage or runtime error.`;

/**
 * Parse a patterns file into compiled regular expressions.
 * Blank lines and comment lines (leading whitespace + #) are ignored.
 */
export function parsePatterns(text) {
  const patterns = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const source = rawLine.trim();
    if (!source || source.startsWith('#')) continue;
    let regex;
    try {
      regex = new RegExp(source);
    } catch (err) {
      throw new Error(`invalid pattern ${JSON.stringify(source)}: ${err.message}`);
    }
    patterns.push({ source, regex });
  }
  return patterns;
}

/** Recursively collect regular files, skipping ignored directories and symlinks. */
export async function walkFiles(rootDir) {
  const files = [];

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  return files;
}

/** Scan relative filenames and UTF-8 text contents; binary files skip contents. */
export async function scanDirectory(targetDir, patterns) {
  const root = path.resolve(targetDir);
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw new Error(`target is not a directory: ${targetDir}`);
  }

  const violations = [];
  const files = await walkFiles(root);

  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');

    for (const { source, regex } of patterns) {
      if (regex.test(rel)) {
        violations.push({ file: rel, line: 0, pattern: source });
      }
    }

    const buffer = await readFile(file);
    if (buffer.includes(0)) continue;

    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      for (const { source, regex } of patterns) {
        regex.lastIndex = 0;
        if (regex.test(lines[i])) {
          violations.push({ file: rel, line: i + 1, pattern: source });
        }
      }
    }
  }

  return violations;
}

function parseArgs(argv) {
  const options = { target: '.', patterns: undefined, selfTest: false, help: false };
  let positionalSeen = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--self-test') {
      options.selfTest = true;
    } else if (arg === '--patterns') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--patterns requires a file path');
      }
      options.patterns = value;
      i += 1;
    } else if (arg.startsWith('--patterns=')) {
      const value = arg.slice('--patterns='.length);
      if (!value) throw new Error('--patterns requires a file path');
      options.patterns = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      if (positionalSeen) throw new Error(`unexpected argument: ${arg}`);
      options.target = arg;
      positionalSeen = true;
    }
  }

  return options;
}

async function runSelfTest() {
  const scriptPath = fileURLToPath(import.meta.url);
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'plinth-scrub-selftest-'));

  try {
    const patternsPath = path.join(tempRoot, 'patterns.txt');
    await writeFile(patternsPath, `# synthetic self-test pattern\n\n${SELF_TEST_PATTERN}\n`);

    const dirtyDir = path.join(tempRoot, 'dirty');
    await mkdir(dirtyDir);
    await writeFile(path.join(dirtyDir, 'planted.txt'), `clean line\n${SELF_TEST_TOKEN}\n`);

    const cleanDir = path.join(tempRoot, 'clean');
    await mkdir(cleanDir);
    await writeFile(path.join(cleanDir, 'clean.txt'), 'nothing to see here\n');

    const dirty = spawnSync(
      process.execPath,
      [scriptPath, dirtyDir, '--patterns', patternsPath],
      { encoding: 'utf8' },
    );
    if (dirty.status !== 1) {
      throw new Error(`expected planted token scan to exit 1, got ${dirty.status}`);
    }
    if (!dirty.stdout.includes(`planted.txt:2: ${SELF_TEST_PATTERN}`)) {
      throw new Error(`planted token violation missing from output: ${dirty.stdout.trim()}`);
    }

    const clean = spawnSync(
      process.execPath,
      [scriptPath, cleanDir, '--patterns', patternsPath],
      { encoding: 'utf8' },
    );
    if (clean.status !== 0) {
      throw new Error(`expected clean scan to exit 0, got ${clean.status}`);
    }

    console.log('scrub-gate self-test passed');
    return 0;
  } catch (err) {
    console.error(`scrub-gate self-test failed: ${err.message}`);
    return 1;
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`scrub-gate: ${err.message}`);
    console.error(USAGE);
    return 2;
  }

  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.selfTest) {
    return runSelfTest();
  }

  const patternsFile = options.patterns ?? process.env.SCRUB_FORBIDDEN_FILE;
  if (!patternsFile) {
    console.error('scrub-gate: no pattern file specified; use --patterns <file> or set SCRUB_FORBIDDEN_FILE');
    return 2;
  }

  let patterns;
  try {
    patterns = parsePatterns(await readFile(patternsFile, 'utf8'));
  } catch (err) {
    console.error(`scrub-gate: cannot load patterns: ${err.message}`);
    return 2;
  }
  if (patterns.length === 0) {
    console.error(`scrub-gate: no patterns found in ${patternsFile}`);
    return 2;
  }

  let violations;
  try {
    violations = await scanDirectory(options.target, patterns);
  } catch (err) {
    console.error(`scrub-gate: ${err.message}`);
    return 2;
  }

  for (const violation of violations) {
    console.log(`${violation.file}:${violation.line}: ${violation.pattern}`);
  }
  return violations.length > 0 ? 1 : 0;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`scrub-gate: ${err.message}`);
      process.exitCode = 2;
    });
}

#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKIP_DIRS = new Set(['.git', 'node_modules', '.staging-input']);

const SELF_TEST_PATTERN = 'COMMONS_SCRUB_SELFTEST_TOKEN_[0-9A-F]+';
const SELF_TEST_TOKEN = 'COMMONS_SCRUB_SELFTEST_TOKEN_9F3A2C';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_PATTERNS_FILE = path.join(TOOL_DIR, 'public-patterns.txt');
export const ALLOWLIST_FILE = path.join(TOOL_DIR, 'allowlist.txt');

const USAGE = `Usage: node tools/scrub-gate/scan.mjs [target] [--history] [--patterns <file>] [--self-test]

Scans every file under target (default: .) for forbidden regex patterns.
The public pattern set (tools/scrub-gate/public-patterns.txt) is always applied.
A private pattern set is applied in addition when --patterns <file>,
SCRUB_FORBIDDEN_FILE (a file) or SCRUB_FORBIDDEN_PATTERNS (the text itself) is set.
Blank lines and lines starting with # in a patterns file are ignored.
A pattern prefixed with "name:" is matched against file paths only.
Public-pattern hits in paths listed in tools/scrub-gate/allowlist.txt
("<glob> | <reason>" per line) are ignored.

Options:
  --history          Scan git history of target instead of the working tree:
                     commit messages, author/committer names and emails, and
                     every file name ever committed, on all refs
  --patterns <file>  Read private forbidden regex patterns from <file>
  --redact           Print private pattern numbers instead of pattern text
                     (automatic when GITHUB_ACTIONS=true)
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
    const nameOnly = source.startsWith('name:');
    let regex;
    try {
      regex = new RegExp(nameOnly ? source.slice('name:'.length) : source);
    } catch (err) {
      throw new Error(`invalid pattern ${JSON.stringify(source)}: ${err.message}`);
    }
    patterns.push({ source, regex, nameOnly });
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

/**
 * Parse an allowlist: "<glob> | <reason>" per line. A reason is mandatory.
 * Globs: ** matches across directories, * within one path segment.
 */
export function parseAllowlist(text) {
  const entries = [];
  for (const [i, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sep = line.indexOf('|');
    const glob = sep < 0 ? line : line.slice(0, sep).trim();
    const reason = sep < 0 ? '' : line.slice(sep + 1).trim();
    if (!glob || !reason) {
      throw new Error(`allowlist line ${i + 1}: expected "<glob> | <reason>"`);
    }
    const re = new RegExp(
      '^' +
        glob
          .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
          .replace(/\*\*/g, '\u0000')
          .replace(/\*/g, '[^/]*')
          .replace(/\u0000/g, '.*') +
        '$',
    );
    entries.push({ glob, reason, regex: re, used: false });
  }
  return entries;
}

function isAllowed(allowlist, rel) {
  for (const entry of allowlist) {
    if (entry.regex.test(rel)) {
      entry.used = true;
      return true;
    }
  }
  return false;
}

/**
 * Scan relative filenames and UTF-8 text contents; binary files skip contents.
 * `patterns` are applied everywhere. `publicPatterns` are applied too but
 * their hits are dropped for paths matched by `allowlist`.
 */
export async function scanDirectory(targetDir, patterns, { publicPatterns = [], allowlist = [] } = {}) {
  const root = path.resolve(targetDir);
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw new Error(`target is not a directory: ${targetDir}`);
  }

  const violations = [];
  const files = await walkFiles(root);

  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const allowed = publicPatterns.length > 0 && isAllowed(allowlist, rel);
    const active = allowed ? patterns : [...patterns, ...publicPatterns];

    for (const p of active) {
      if (p.regex.test(rel)) {
        violations.push({ file: rel, line: 0, pattern: p.source, private: p.private });
      }
    }

    const buffer = await readFile(file);
    if (buffer.includes(0)) continue;

    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      for (const p of active) {
        if (p.nameOnly) continue;
        if (p.regex.test(lines[i])) {
          violations.push({ file: rel, line: i + 1, pattern: p.source, private: p.private });
        }
      }
    }
  }

  return violations;
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.error || r.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${(r.error?.message ?? r.stderr ?? '').trim()}`);
  }
  return r.stdout;
}

/**
 * Scan git history on all refs: commit messages, author and committer
 * identities, and every file name ever present in a commit.
 */
export function scanHistory(targetDir, patterns, { publicPatterns = [], allowlist = [] } = {}) {
  const cwd = path.resolve(targetDir);
  const violations = [];
  const all = [...patterns, ...publicPatterns];
  const contentPatterns = all.filter((p) => !p.nameOnly);

  const meta = git(cwd, [
    'log', '--all', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e',
  ]);
  const fields = ['author-name', 'author-email', 'committer-name', 'committer-email', 'message'];
  for (const record of meta.split('\x1e')) {
    const parts = record.replace(/^\n/, '').split('\x1f');
    if (parts.length < 6) continue;
    const sha = parts[0].slice(0, 12);
    fields.forEach((field, i) => {
      for (const p of contentPatterns) {
        if (p.regex.test(parts[i + 1])) {
          violations.push({ file: `history:${sha}`, line: field, pattern: p.source, private: p.private });
        }
      }
    });
  }

  const names = git(cwd, ['log', '--all', '--format=%x01%H', '--name-only', '-z', '--no-renames']);
  let sha = '';
  const seen = new Set();
  for (const token of names.split('\0')) {
    if (token.startsWith('\x01')) {
      sha = token.slice(1, 13);
      continue;
    }
    const rel = token.replace(/^\n+/, '');
    if (!rel) continue;
    const key = `${sha}\0${rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const active = isAllowed(allowlist, rel) ? patterns : all;
    for (const p of active) {
      if (p.regex.test(rel)) {
        violations.push({ file: `history:${sha}`, line: `file ${rel}`, pattern: p.source, private: p.private });
      }
    }
  }
  return violations;
}

function parseArgs(argv) {
  const options = { target: '.', patterns: undefined, selfTest: false, help: false, history: false, redact: false };
  let positionalSeen = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--history') {
      options.history = true;
    } else if (arg === '--redact') {
      options.redact = true;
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
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'commons-scrub-selftest-'));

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

  let publicPatterns;
  let allowlist;
  try {
    publicPatterns = parsePatterns(await readFile(PUBLIC_PATTERNS_FILE, 'utf8'));
    allowlist = parseAllowlist(await readFile(ALLOWLIST_FILE, 'utf8').catch(() => ''));
  } catch (err) {
    console.error(`scrub-gate: cannot load public patterns or allowlist: ${err.message}`);
    return 2;
  }
  if (publicPatterns.length === 0) {
    console.error(`scrub-gate: no patterns found in ${PUBLIC_PATTERNS_FILE}`);
    return 2;
  }

  let patterns = [];
  const patternsFile = options.patterns ?? process.env.SCRUB_FORBIDDEN_FILE;
  const inline = process.env.SCRUB_FORBIDDEN_PATTERNS;
  try {
    let privateText = '';
    if (patternsFile) privateText += `${await readFile(patternsFile, 'utf8')}\n`;
    if (!options.patterns && inline && inline.trim()) privateText += `${inline}\n`;
    patterns = parsePatterns(privateText).map((p) => ({ ...p, private: true }));
  } catch (err) {
    console.error(`scrub-gate: cannot load patterns: ${err.message}`);
    return 2;
  }
  const hasPrivate = Boolean(patternsFile) || Boolean(inline && inline.trim());
  if (hasPrivate && patterns.length === 0) {
    console.error('scrub-gate: private pattern source was set but contains no patterns');
    return 2;
  }
  console.error(
    hasPrivate
      ? `scrub-gate: public set (${publicPatterns.length}) + private set (${patterns.length}) patterns`
      : `scrub-gate: public set only (${publicPatterns.length} patterns); private set not configured`,
  );

  const redact = options.redact || process.env.GITHUB_ACTIONS === 'true';
  const opts = { publicPatterns, allowlist };
  let violations;
  try {
    if (options.history) {
      violations = scanHistory(options.target, patterns, opts);
    } else {
      violations = await scanDirectory(options.target, patterns, opts);
    }
  } catch (err) {
    console.error(`scrub-gate: ${err.message}`);
    return 2;
  }

  let privateIndex = new Map();
  for (const violation of violations) {
    let label = violation.pattern;
    if (violation.private && redact) {
      if (!privateIndex.has(label)) privateIndex.set(label, privateIndex.size + 1);
      label = `private-pattern-${privateIndex.get(label)}`;
    }
    console.log(`${violation.file}:${violation.line}: ${label}`);
  }
  if (!options.history) {
    for (const entry of allowlist) {
      if (!entry.used) console.error(`scrub-gate: warning: allowlist entry matched nothing: ${entry.glob}`);
    }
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

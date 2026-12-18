#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
// ProjectHub version gate.
//
// Nextcloud appends the app version to every ProjectHub asset URL (`?v=`), and nginx
// serves those `immutable`. A change to shipped code that keeps the same version
// leaves browsers on the old assets, and the route cache (keyed on app versions)
// keeps serving old routes. So:
//
//   1. appinfo/info.xml <version> must equal package.json "version", always.
//   2. If the diff base..head touches shipped app code (src/, css/, js/, templates/,
//      lib/ under nextcloud/projecthub, test files excluded), the info.xml
//      version must differ from the base's and be higher.
//
// A base that is missing, all zeros (new branch) or cannot be resolved (force-push)
// skips rule 2 with a notice; rule 1 still runs.
//
// Usage: node nextcloud/projecthub/ci/checkProjecthubVersion.mjs [--base <sha>] [--head <ref>] [--repo <dir>]
// Exit 0 = pass, 1 = gate failed, 2 = usage error.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const APP = 'nextcloud/projecthub';
const SHIPPED = /^nextcloud\/projecthub\/(src|css|js|templates|lib)\//;
const TEST_FILE = /(\.test\.[cm]?[jt]s$|\/__tests__\/)/;

export function parseInfoVersion(xml) {
  const m = /<version>\s*([^<\s]+)\s*<\/version>/.exec(xml || '');
  return m ? m[1] : null;
}

export function parsePackageVersion(json) {
  try {
    return JSON.parse(json).version ?? null;
  } catch {
    return null;
  }
}

/** -1, 0 or 1. Numeric dot segments; a missing segment counts as 0. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function shippedChanges(files) {
  return files.filter((f) => SHIPPED.test(f) && !TEST_FILE.test(f));
}

/**
 * Pure decision. `changed` is null when no usable base exists.
 * Returns { ok, errors: string[], notes: string[] }.
 */
export function evaluate({ changed, baseInfo, headInfo, headPkg }) {
  const errors = [];
  const notes = [];
  if (!headInfo) errors.push(`${APP}/appinfo/info.xml has no <version>.`);
  if (!headPkg) errors.push(`${APP}/package.json has no "version".`);
  if (headInfo && headPkg && headInfo !== headPkg) {
    errors.push(`info.xml version ${headInfo} != package.json version ${headPkg}; bump both together.`);
  }
  if (changed === null) {
    notes.push('No usable diff base; skipped the bump-on-change check.');
    return { ok: errors.length === 0, errors, notes };
  }
  const shipped = shippedChanges(changed);
  if (shipped.length === 0) {
    notes.push('No shipped ProjectHub code changed; no bump required.');
  } else if (!baseInfo) {
    notes.push('ProjectHub has no info.xml at the base; treating it as new.');
  } else if (headInfo && compareVersions(headInfo, baseInfo) <= 0) {
    const sample = shipped.slice(0, 5).map((f) => `  ${f}`).join('\n');
    const more = shipped.length > 5 ? `\n  … and ${shipped.length - 5} more` : '';
    errors.push(
      `Shipped ProjectHub code changed but the version did not go up (base ${baseInfo}, head ${headInfo}).\n` +
        `Bump <version> in appinfo/info.xml and "version" in package.json. Changed:\n${sample}${more}`,
    );
  } else {
    notes.push(`Version ${baseInfo} -> ${headInfo} covers ${shipped.length} shipped file(s).`);
  }
  return { ok: errors.length === 0, errors, notes };
}

function parseArgs(argv) {
  const out = { base: '', head: 'HEAD', repo: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') out.base = argv[++i] ?? '';
    else if (a === '--head') out.head = argv[++i] ?? 'HEAD';
    else if (a === '--repo') out.repo = argv[++i] ?? out.repo;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\nUsage: checkProjecthubVersion.mjs [--base <sha>] [--head <ref>] [--repo <dir>]`);
    return 2;
  }
  const git = (...a) => execFileSync('git', ['-C', args.repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const show = (ref, path) => {
    try {
      return git('show', `${ref}:${path}`);
    } catch {
      return null;
    }
  };

  const headInfo = parseInfoVersion(show(args.head, `${APP}/appinfo/info.xml`));
  const headPkg = parsePackageVersion(show(args.head, `${APP}/package.json`));

  let changed = null;
  let baseInfo = null;
  if (args.base && !/^0+$/.test(args.base)) {
    try {
      git('cat-file', '-e', `${args.base}^{commit}`);
      changed = git('diff', '--name-only', args.base, args.head, '--', APP).split('\n').filter(Boolean);
      baseInfo = parseInfoVersion(show(args.base, `${APP}/appinfo/info.xml`));
    } catch {
      changed = null;
    }
  }

  const { ok, errors, notes } = evaluate({ changed, baseInfo, headInfo, headPkg });
  for (const n of notes) console.log(n);
  for (const e of errors) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${e.replace(/\n/g, '%0A')}` : `ERROR: ${e}`);
  }
  if (ok) console.log(`ProjectHub version gate passed (${headInfo}).`);
  return ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}

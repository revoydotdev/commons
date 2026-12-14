// The CI version gate (scripts/ci/checkProjecthubVersion.mjs): pure decision table,
// then the CLI against a throwaway git repo with synthetic commits, both ways.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../scripts/ci/checkProjecthubVersion.mjs', import.meta.url));
const { evaluate, compareVersions, shippedChanges, parseInfoVersion } = await import(script);

const APP = 'nextcloud-apps/projecthub';

test('compareVersions orders numerically', () => {
  assert.equal(compareVersions('1.46.0', '1.47.0'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.46', '1.46.0'), 0);
});

test('shippedChanges ignores tests, docs and appinfo', () => {
  const files = [
    `${APP}/src/App.vue`,
    `${APP}/src/App.test.js`,
    `${APP}/tests/digest.test.mjs`,
    `${APP}/appinfo/info.xml`,
    `${APP}/lib/Service/X.php`,
    `${APP}/css/bar.css`,
    `${APP}/package.json`,
  ];
  assert.deepEqual(shippedChanges(files), [`${APP}/src/App.vue`, `${APP}/lib/Service/X.php`, `${APP}/css/bar.css`]);
});

test('parseInfoVersion reads the app version', () => {
  assert.equal(parseInfoVersion('<info><version>1.46.0</version></info>'), '1.46.0');
  assert.equal(parseInfoVersion('<info></info>'), null);
});

test('evaluate: decision table', () => {
  const css = [`${APP}/css/bar.css`];
  assert.equal(evaluate({ changed: css, baseInfo: '1.46.0', headInfo: '1.46.0', headPkg: '1.46.0' }).ok, false);
  assert.equal(evaluate({ changed: css, baseInfo: '1.46.0', headInfo: '1.47.0', headPkg: '1.47.0' }).ok, true);
  assert.equal(evaluate({ changed: css, baseInfo: '1.46.0', headInfo: '1.45.0', headPkg: '1.45.0' }).ok, false);
  assert.equal(evaluate({ changed: css, baseInfo: '1.46.0', headInfo: '1.47.0', headPkg: '1.46.0' }).ok, false);
  assert.equal(evaluate({ changed: [`${APP}/tests/x.test.mjs`], baseInfo: '1.46.0', headInfo: '1.46.0', headPkg: '1.46.0' }).ok, true);
  assert.equal(evaluate({ changed: null, baseInfo: null, headInfo: '1.46.0', headPkg: '1.46.0' }).ok, true);
  assert.equal(evaluate({ changed: null, baseInfo: null, headInfo: '1.46.0', headPkg: '1.47.0' }).ok, false);
});

test('CLI against synthetic commits', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-version-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  const setVersion = (info, pkg = info) => {
    write(`${APP}/appinfo/info.xml`, `<info><version>${info}</version></info>\n`);
    write(`${APP}/package.json`, JSON.stringify({ name: 'projecthub', version: pkg }) + '\n');
  };
  const commit = (msg) => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--no-gpg-sign', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  const run = (base, head) =>
    spawnSync(process.execPath, [script, '--repo', dir, '--base', base, '--head', head], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: '' },
    });

  git('init', '-q');
  setVersion('1.46.0');
  write(`${APP}/css/bar.css`, 'a{}\n');
  const base = commit('base');

  write(`${APP}/css/bar.css`, 'a{color:red}\n');
  const noBump = commit('css change, no bump');
  const r1 = run(base, noBump);
  assert.equal(r1.status, 1, r1.stdout + r1.stderr);
  assert.match(r1.stderr, /did not go up/);

  setVersion('1.47.0');
  const bumped = commit('bump');
  const r2 = run(base, bumped);
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);

  setVersion('1.48.0', '1.47.0');
  const mismatch = commit('half bump');
  const r3 = run(bumped, mismatch);
  assert.equal(r3.status, 1, r3.stdout + r3.stderr);
  assert.match(r3.stderr, /!= package\.json/);

  setVersion('1.48.0');
  write(`${APP}/tests/a.test.mjs`, '// test only\n');
  const fixed = commit('fix pkg');
  write(`${APP}/tests/a.test.mjs`, '// test only, edited\n');
  const testOnly = commit('test only');
  const r4 = run(fixed, testOnly);
  assert.equal(r4.status, 0, r4.stdout + r4.stderr);

  // A new branch (all-zero before) or an unknown base skips the bump rule.
  assert.equal(run('0000000000000000000000000000000000000000', noBump).status, 0);
  assert.equal(run('deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', noBump).status, 0);
});

// Policy logic of occ projecthub:attach-board-files. PHP runs through the harness (php, or docker php:8.3-cli).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const [cmd, args] = hasPhp
  ? ['php', ['tests/php/attach-harness.php']]
  : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli-alpine', 'php', '/a/tests/php/attach-harness.php']];
const r = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const URL1 = 'https://x.org/cloud/index.php/f/55';

test('row validation', () => {
  assert.deepEqual(r.valid, []);
  assert.equal(r.badKind.length, 1);
  assert.equal(r.badSha.length, 1);
  assert.equal(r.badName[0].length, 1);
  assert.equal(r.badName[1].length, 1);
  assert.equal(r.badPath[0].length, 1);
  assert.equal(r.badPath[1].length, 1);
  assert.equal(r.badId.length, 2);
  assert.equal(r.notArray.length, 1);
  assert.deepEqual(r.cleanPath, ['a/b/c', null]);
});

test('imported names lose leading periods', () => {
  assert.deepEqual(r.cleanName, ['env', 'hidden.pdf', 'spaced', 'plain.pdf', 'file']);
});

test('clash naming and destination decisions', () => {
  assert.deepEqual(r.clash, ['a (bc-9).pdf', 'noext (bc-9)', '.hidden (bc-9)', 'x.tar (bc-9).gz']);
  assert.deepEqual(r.destNew, { name: 'a.pdf', action: 'create' });
  assert.deepEqual(r.destSame, { name: 'a.pdf', action: 'exists' });
  assert.deepEqual(r.destClash, { name: 'a (bc-9).pdf', action: 'create' });
  assert.deepEqual(r.destClashSame, { name: 'a (bc-9).pdf', action: 'exists' });
  assert.equal(r.destConflict.action, 'conflict');
});

test('a Basecamp link with the filename as label is retargeted; others are untouched', () => {
  assert.equal(r.replace.outcome, 'replaced');
  assert.equal(r.replace.body, `see [a.pdf](${URL1}) ok [other](https://3.basecamp.com/1/blobs/abc/download/a.pdf)`);
  assert.equal(r.replaceEscaped.outcome, 'replaced');
  assert.equal(r.replaceEscaped.body, `[a\\[1\\].pdf](${URL1})`);
  assert.equal(r.noReplaceNonBasecamp.outcome, 'linked');
});

test('otherwise a paperclip line is appended; consecutive ones stack', () => {
  assert.equal(r.append.body, `hello\n\n\u{1F4CE} [a.pdf](${URL1})`);
  assert.equal(r.appendSecond.body, `hello\n\n\u{1F4CE} [a.pdf](${URL1})\n\u{1F4CE} [b\\[1\\].pdf](https://x.org/cloud/index.php/f/56)`);
  assert.equal(r.appendEmpty.body, `\u{1F4CE} [a.pdf](${URL1})`);
});

test('idempotent: an existing internal link is left alone; /f/5 is not /f/55', () => {
  assert.equal(r.already.outcome, 'already');
  assert.equal(r.prefixId.outcome, 'linked');
  assert.deepEqual(r.idem, ['replaced', 'already', true, 'linked', 'already', true]);
});

test('body cap and summary', () => {
  assert.deepEqual(r.fits, [true, false]);
  assert.deepEqual(r.summary, { copied: 2, linked: 1, replaced: 1, already: 1, unmatched: 1, error: 1 });
});

test('command is registered, copy-only and share-free', () => {
  assert.match(read('appinfo/info.xml'), /Command\\AttachBoardFiles/);
  const src = read('lib/Command/AttachBoardFiles.php');
  assert.doesNotMatch(src, /->delete\(\)|->move\(|IShare|ShareManager|->rename\(/);
  assert.match(src, /'apply'/);
});

test('comments are edited in oc_comments, never via ICommentsManager (1000-char hydrate cap, update events)', () => {
  const code = read('lib/Command/AttachBoardFiles.php').replace(/\/\*\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /ICommentsManager|->save\(|setMessage\(/);
  assert.match(code, /update\('comments'\)[\s\S]*andWhere\(\$u->expr\(\)->eq\('message'/);
});

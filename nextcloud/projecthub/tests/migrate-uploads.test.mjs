// Planning logic for occ projecthub:migrate-uploads, run through the PHP harness
// (php, or docker php:8.3-cli). The id-preservation proof needs a live stack.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const [cmd, args] = hasPhp
  ? ['php', ['tests/php/planner-harness.php']]
  : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli', 'php', '/a/tests/php/planner-harness.php']];
const r = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));

test('moves loose items; skips Docs, Uploads, dotfiles', () => {
  assert.deepEqual(r.basic.map((x) => [x.name, x.action]), [
    ['a.txt', 'move'], ['Old stuff', 'move'], ['Docs', 'skip'], ['Uploads', 'skip'], ['.attachments', 'skip'],
  ]);
});

test('collisions are reported, never moved', () => {
  assert.deepEqual(r.conflict.map((x) => [x.name, x.action]), [['a.txt', 'conflict'], ['b.txt', 'move']]);
  assert.match(r.conflict[0].reason, /already exists/);
});

test('extra skips and case-sensitive names; plan keeps file ids', () => {
  assert.equal(r.extraSkip.find((x) => x.name === 'keep.txt').action, 'skip');
  assert.equal(r.caseSensitive.find((x) => x.name === 'A.txt').action, 'move');
  assert.deepEqual(r.basic.map((x) => x.fileId), [11, 12, 13, 14, 15]);
});

test('command is registered and never deletes or disk-moves', () => {
  const info = fs.readFileSync(new URL('../appinfo/info.xml', import.meta.url), 'utf8');
  assert.match(info, /<command>OCA\\ProjectHub\\Command\\MigrateUploads<\/command>/);
  const src = fs.readFileSync(new URL('../lib/Command/MigrateUploads.php', import.meta.url), 'utf8');
  assert.match(src, /->move\(/);
  assert.doesNotMatch(src, /->delete\(|\brename\(|shell_exec|exec\(/);
  assert.match(src, /\$apply = \(bool\)\$input->getOption\('apply'\)/);
  assert.match(src, /ID_CHANGED/);
  assert.ok(!fs.existsSync(new URL('../scripts/migrate-uploads.sh', import.meta.url)));
});

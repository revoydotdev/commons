// Policy logic of occ projecthub:relink-board-links. PHP runs through the harness (php, or docker php:8.3-cli).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const [cmd, args] = hasPhp
  ? ['php', ['tests/php/relink-harness.php']]
  : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli-alpine', 'php', '/a/tests/php/relink-harness.php']];
const r = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const A = 'https://3.basecamp.com/1/buckets/2/messages/3';
const N = 'https://x.org/cloud/apps/projecthub/p/5/board/9';
const F = 'https://x.org/cloud/index.php/f/7';

test('markdown links are repointed, labels kept (or rewritten when the label is the URL)', () => {
  assert.equal(r.link.body, `see [the post](${N}) now`);
  assert.equal(r.link.replaced, 1);
  assert.equal(r.selfLabel.body, `[${N}](${N})`);
  assert.equal(r.escapedLabel.body, `[a\\]b](${N})`);
});

test('unlink keeps the text and drops the URL; a self-labelled link disappears', () => {
  assert.equal(r.unlinkLabel.body, 'Join us!');
  assert.equal(r.unlinkSelf.body, 'x  y');
  assert.equal(r.unlinkLabel.unlinked, 1);
});

test('images, autolinks and bare URLs', () => {
  assert.equal(r.image.body, `![a b.png](${F})`);
  assert.equal(r.auto.body, `<${N}> and `);
  assert.equal(r.bare.body, `go ${N} or .`);
});

test('exact-URL matching only; unmapped and keep are left alone', () => {
  assert.equal(r.prefixSafe.body, `[x](${A}4)`);
  assert.equal(r.prefixSafe.replaced, 0);
  assert.deepEqual(r.prefixSafe.unknown, [`${A}4`]);
  assert.equal(r.unknown.replaced + r.unknown.unlinked, 0);
  assert.equal(r.keep.body, `[z](${A})`);
});

test('a balanced (1) inside a Basecamp URL is part of the URL', () => {
  assert.equal(r.paren.body, '[Logo (1).png](https://x.org/f/1)[L2](https://x.org/f/2)');
  assert.equal(r.paren.replaced, 2);
});

test('a label that is a different Basecamp URL is rewritten in the same pass', () => {
  assert.equal(r.labelUrl.body, `[](${N})`);
  assert.deepEqual([r.labelUrl.replaced, r.labelUrl.unlinked], [1, 1]);
  assert.equal(r.labelUrlKeep.body, `[${N}](https://3.basecamp.com/1/buckets/2/todos/8)`);
});

test('idempotent: a second pass changes nothing', () => {
  assert.deepEqual(r.idem, [true, 0, 0]);
});

test('map validation', () => {
  assert.deepEqual(r.validOk, []);
  assert.equal(Object.keys(r.validBad).length, 4);
});

test('command writes with a message guard, never via ICommentsManager, and ledgers the old text', () => {
  const code = read('lib/Command/RelinkBoardLinks.php').replace(/\/\*\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /ICommentsManager|->save\(|setMessage\(/);
  assert.match(code, /andWhere\(\$u->expr\(\)->eq\(\$col/);
  assert.match(code, /'old' => \$old/);
  assert.match(read('appinfo/info.xml'), /Command\\RelinkBoardLinks/);
});

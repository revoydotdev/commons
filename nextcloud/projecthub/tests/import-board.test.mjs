// Planning logic and safety properties of occ projecthub:import-board.
// PHP runs through the harness (php, or docker php:8.3-cli); DB behaviour needs a live stack.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const [cmd, args] = hasPhp
  ? ['php', ['tests/php/import-harness.php']]
  : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli', 'php', '/a/tests/php/import-harness.php']];
const r = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('gmail dot-stripping, +tag and case fold; other domains only lower-case', () => {
  assert.deepEqual(r.canon, ['ab@gmail.com', 'a.b@example.org']);
  assert.equal(r.matchDots.uid, 'ann');
  assert.equal(r.matchPlus.uid, 'ann');
  assert.equal(r.matchCase.uid, 'bob');
  assert.equal(r.matchDots.fallback, false);
});

test('unknown, missing, masked and ambiguous creators fall back to cms-svc', () => {
  for (const k of ['ambiguous', 'unknown', 'noEmail', 'masked', 'nameAmbiguous', 'singleName']) {
    assert.equal(r[k].uid, 'cms-svc', k);
    assert.equal(r[k].fallback, true, k);
  }
  assert.equal(r.index['twin@example.org'], null);
  assert.equal(r.names['twin person'], null);
});

test('masked Basecamp emails are ignored; a unique full name matches; an author map wins', () => {
  assert.deepEqual([r.byName.uid, r.byName.via], ['ann', 'name']);
  assert.deepEqual([r.override.uid, r.override.via], ['admin2', 'map']);
  assert.equal(r.matchDots.via, 'email');
  assert.equal('roy' in r.names, false); // single-token names are too weak
});

test('fallback posts get an Originally posted by first line; matched ones are untouched', () => {
  assert.equal(r.byline[0], '_Originally posted by Jo Doe_\n\nhi');
  assert.equal(r.byline[1], 'hi');
});

test('subject and body limits', () => {
  assert.deepEqual(r.subject, ['a b', '(untitled)', 512]);
  assert.equal(r.bodyCap, 20000);
  assert.deepEqual(r.epoch, [1577934245, null, null]);
});

test('bundle validation rejects the Basecamp Archive, duplicates, bad versions and missing fields', () => {
  assert.deepEqual(r.valid, []);
  assert.match(r.archive.join(), /Basecamp Archive/);
  assert.match(r.badMsg.join(), /bcId, subject, markdown/);
  assert.match(r.dupMsg.join(), /duplicated/);
  assert.match(r.badVersion.join(), /version/);
});

test('import path is silent: direct inserts, no Manager::announce, no comment events, no jobs', () => {
  const src = read('lib/Service/BoardImporter.php');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /announce\(|ICommentsManager|->save\(|IJobList|NotificationQueueJob|createNotification|notify\(/);
  assert.match(code, /'announcement_not_types' => \$qb->createNamedParameter\(0,/);
  assert.match(code, /insert\('announcements'\)/);
  assert.match(code, /insert\('comments'\)/);
});

test('ledger, rollback and registration are wired', () => {
  const imp = read('lib/Service/BoardImporter.php');
  assert.match(imp, /isset\(\$ledger\['message'\]\[\$bcId\]\)/);
  assert.match(imp, /isset\(\$ledger\['comment'\]\[\$cId\]\)/);
  assert.match(imp, /function rollback/);
  assert.match(read('appinfo/info.xml'), /<command>OCA\\ProjectHub\\Command\\ImportBoard<\/command>/);
  assert.match(read('lib/Migration/Version151Date20261027000000.php'), /ph_bimport_bc/);
  assert.match(read('lib/Command/ImportBoard.php'), /'dry-run'/);
});

// ResourceResolver::bucketGroupRows and ContextService::candidates (the superset filter in front
// of the forward resolvers) are pure, so they run under php or docker php.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const hasDocker = !hasPhp && spawnSync('docker', ['version']).status === 0;
const harness = 'tests/php/context-harness.php';
const opts = { skip: !hasPhp && !hasDocker ? 'php and docker unavailable' : false };
let out;
const run = () => {
  if (out) return out;
  const [cmd, args] = hasPhp
    ? ['php', [harness]]
    : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, '-w', '/a', 'php:8.3-cli-alpine', 'php', harness]];
  return (out = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' })));
};

test('bucketGroupRows drops ignored groups, applies projectScope, and fills ids without rows', opts, () => {
  const b = run().bucket;
  assert.deepEqual(b['1'], ['proj-alpha', 'tier-active-alpha']);
  assert.deepEqual(b['2'], ['org-admins']);
  assert.deepEqual(b['3'], []);
  assert.deepEqual(b['4'], []);
  assert.equal(b['9'], undefined);
});

test('bucketGroupRows equals what groupsFor builds per id', opts, () => {
  assert.deepEqual(run().bucket, run().perId);
});

test('spreed candidates: pin, group intersection, title (exact and normalized), order, superset', opts, () => {
  const s = run().spreed;
  assert.deepEqual(s.pin, [3]);
  assert.deepEqual(s.pinOther, []);
  assert.deepEqual(s.groups, [2]);
  assert.deepEqual(s.orderPreserved, [1, 3]);
  assert.deepEqual(s.exactTitle, [4]);
  assert.deepEqual(s.fuzzyTitle, [4]);
  assert.deepEqual(s.bareNameNoMatch, []);
  assert.deepEqual(s.none, []);
  assert.deepEqual(s.adminOnlyGroupsStillCandidate, [5]);
});

test('deck candidates: pin, groups, title, inactive board leaves only pins', opts, () => {
  const d = run().deck;
  assert.deepEqual(d.pin, [2]);
  assert.deepEqual(d.pinStr, [2]);
  assert.deepEqual(d.groups, [1]);
  assert.deepEqual(d.exactTitle, [3]);
  assert.deepEqual(d.fuzzyTitle, [2]);
  assert.deepEqual(d.chatTitleNoMatch, []);
  assert.deepEqual(d.inactiveBoard, []);
});

test('calendar candidates: pins match shared copies, groups intersect, no title fallback', opts, () => {
  const c = run().calendar;
  assert.deepEqual(c.pin, [2]);
  assert.deepEqual(c.pinSharedCopy, [2]);
  assert.deepEqual(c.pinOther, []);
  assert.deepEqual(c.groups, [3]);
  assert.deepEqual(c.noTitleFallback, []);
});

test('calendarBases lists the uri and every prefix before a _shared_by_ marker', opts, () => {
  assert.deepEqual(run().bases, [['plain'], ['cal_shared_by_bob', 'cal'], ['a_shared_by_b_shared_by_c', 'a', 'a_shared_by_b']]);
});

test('lookup resolves the target once, filters, then verifies with the forward resolver', () => {
  const service = fs.readFileSync(new URL('../lib/Service/ContextService.php', import.meta.url), 'utf8');
  assert.match(service, /groupsForMany\(/);
  assert.match(service, /talkTarget\(/);
  assert.match(service, /deckTarget\(/);
  assert.match(service, /calendarShareGroups\(/);
  assert.match(service, /\$this->matches\(\$c, \$app, \$ref\)/);
});

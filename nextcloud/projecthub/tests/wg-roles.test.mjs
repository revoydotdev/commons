// Tier model for projects (pure policy; exercised through php).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const [cmd, args] = hasPhp
  ? ['php', ['tests/php/wg-roles-harness.php']]
  : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli-alpine', 'php', '/a/tests/php/wg-roles-harness.php']];
const r = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));

test('chair group name follows the project group', () => {
  assert.deepEqual(r.chairGroup, ['chair-podcast-working-group', null, null, null, null]);
});

test('chairs add members and start calls; active members have no extra actions', () => {
  assert.deepEqual(r.chair, [true, true, false]);
  assert.deepEqual(r.active, [false, false]);
  assert.deepEqual(r.unknown, [false, false]);
  assert.deepEqual(r.activeGroup, ['tier-active-demo', null, null]);
});

test('chair and active get read+update+create+delete+share (31) on the group folder', () => {
  assert.deepEqual(r.perms, [31, 31, 0]);
  assert.equal(r.chairActiveEqual, true);
  assert.equal(r.activeMaySharePerm, true);
});

test('effective chair needs chair-, tier-active- and the project group', () => {
  assert.deepEqual(r.effectiveChair, [true, false, false, false, false]);
});

test('tierFor: admin > chair > active > observer, from one group list', () => {
  assert.deepEqual(r.tiers, ['admin', 'admin', 'chair', 'observer', 'active', 'observer', 'observer', 'observer']);
});

test('chairs roster maps only to real proj groups and never invents chair groups for unmapped rows', () => {
  const doc = JSON.parse(fs.readFileSync(new URL('../../../docs/infra/nextcloud/working-group-chairs.json', import.meta.url), 'utf8'));
  assert.ok(doc.groups.length > 15);
  for (const g of doc.groups) {
    assert.ok(g.chairs.length > 0, g.aboutPageGroup);
    if (g.proj === null) { assert.equal(g.chairGroup, null); continue; }
    assert.match(g.proj, /^proj-[a-z0-9-]+$/);
    assert.equal(g.chairGroup, g.proj.replace(/^proj-/, 'chair-'));
  }
});

test('ProjectController feeds chairs from MembersService, and the service reads the chair group', () => {
  const ctl = fs.readFileSync(new URL('../lib/Controller/ProjectController.php', import.meta.url), 'utf8');
  assert.match(ctl, /'chairs' => \$this->membersService->chairsFor\(/);
  const svc = fs.readFileSync(new URL('../lib/Service/MembersService.php', import.meta.url), 'utf8');
  assert.match(svc, /WorkingGroupRolePolicy::chairGroup\(\$projGroup\)/);
  assert.match(svc, /inGroup\(\$user\)/); // chairs must also be in the project group
});

test('ProjectController exposes myTier and canAddMembers from MembersService', () => {
  const ctl = fs.readFileSync(new URL('../lib/Controller/ProjectController.php', import.meta.url), 'utf8');
  assert.match(ctl, /'myTier' => \$tier/);
  assert.match(ctl, /\$this->membersService->tierFor\(\$uid, \$group\)/);
  assert.match(ctl, /'canAddMembers' => \$group !== null && \(\$isAdmin \|\| \$tier === WorkingGroupRolePolicy::TIER_CHAIR\)/);
  const svc = fs.readFileSync(new URL('../lib/Service/MembersService.php', import.meta.url), 'utf8');
  assert.equal((svc.match(/getUserGroupIds\(/g) || []).length, 2); // one per method, never per tier check
});

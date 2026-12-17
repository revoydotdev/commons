// org-admins is the global-admin group and the Admin project's own group (2026-12-02);
// legacy-superadmin counts as admin until it is retired.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const hasDocker = !hasPhp && spawnSync('docker', ['version']).status === 0;
const harness = 'tests/php/global-admins-harness.php';
const opts = { skip: !hasPhp && !hasDocker ? 'php and docker unavailable' : false };
let out;
const run = () => {
  if (out) return out;
  const [cmd, args] = hasPhp
    ? ['php', [harness]]
    : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, '-w', '/a', 'php:8.3-cli-alpine', 'php', harness]];
  return (out = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' })));
};

test('either global group makes an admin', opts, () => {
  assert.deepEqual(run().isMember, [true, true, false, false]);
});

test('org-admins leaves a project scope that has its own group, and stays as the Admin project', opts, () => {
  const s = run().scope;
  assert.deepEqual(s.project, ['proj-board', 'tier-active-board']);
  assert.deepEqual(s.admin, ['org-admins']);
  assert.deepEqual(s.legacyOnly, ['proj-x']);
});

test('the managed group is the project group, falling back to org-admins, never legacy-superadmin', opts, () => {
  assert.deepEqual(run().pick, ['proj-alpha', 'org-admins', null, null]);
});

test('tiers: global admins are admin anywhere; memberTier ignores admin; the Admin project keeps its chair group', opts, () => {
  assert.deepEqual(run().tier, ['admin', 'admin', 'active', 'chair-staff', null]);
});

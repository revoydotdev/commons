// proj-admin is the global-admin group since 2026-12-02 (patch 0043 + overlay); proj-superadmin still
// counts until it is retired. proj-admin is also the Admin project's own group.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function harness() {
  const args = ['tests/php/project-tier-policy.php'];
  let r = spawnSync('php', args, { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '--network', 'none', '-v', `${root}:/app:ro`, '-w', '/app',
      'php:8.3-cli-alpine', 'php', ...args], { encoding: 'utf8' });
  }
  if (r.error) return null;
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}
const d = harness();
const opts = { skip: d === null ? 'no php or docker' : false };

test('both global groups are admin; proj-admin is still a project slug (the Admin project)', opts, () => {
  const g = d.helpers.globalAdminGroup;
  assert.equal(g.roleProjAdmin, 'admin');
  assert.equal(g.roleLegacy, 'admin');
  assert.equal(g.slugProjAdmin, 'admin');
});

test('proj-admin names a room only where it is the only project group', opts, () => {
  assert.deepEqual(d.helpers.globalAdminGroup.roomMap, { 20: ['admin'], 21: ['demo'] });
});

test('0043: the remaining direct group checks go through isGlobalAdmin; recipients are proj-admin', () => {
  const patch = read('patches/0043-global-admin-group.patch');
  const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.equal((added.match(/ProjectTierResolver::isGlobalAdmin\(/g) || []).length, 2);
  assert.match(added, /\$groupManager->get\('proj-admin'\)/);
  assert.doesNotMatch(added, /proj-superadmin/);
  assert.match(read('patches/series'), /^0043-global-admin-group\.patch$/m);
  const resolver = read('overlay/lib/Commons/ProjectTierResolver.php');
  const fn = resolver.slice(resolver.indexOf('public static function isGlobalAdmin'), resolver.indexOf('public static function invalidateRoomMap'));
  assert.match(fn, /\$gid !== 'admin'/);
  assert.match(fn, /catch \(\\Throwable \$e\)[\s\S]*return false;/);
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const required = Boolean(process.env.CI || process.env.COMMONS_REQUIRE_PHP);

function runHarness() {
  const args = ['tests/php/project-tier-policy.php'];
  let result = spawnSync('php', args, { cwd: root, encoding: 'utf8' });
  if (result.error) {
    result = spawnSync('docker', [
      'run', '--rm', '--network', 'none', '-v', `${root}:/app:ro`, '-w', '/app',
      'php:8.3-cli-alpine', 'php', ...args,
    ], { encoding: 'utf8' });
  }
  if (result.error) return { missing: result.error.message };
  if (result.status !== 0) throw new Error(result.stderr || `PHP harness exited ${result.status}`);
  return { data: JSON.parse(result.stdout) };
}

const run = runHarness();
if (run.missing && required) {
  test('PHP is available (CI / COMMONS_REQUIRE_PHP set)', () => {
    assert.fail(`neither php nor docker could run the policy harness: ${run.missing}`);
  });
}
const options = { skip: run.missing && !required ? `no php or docker: ${run.missing}` : false };
const d = run.data;

const find = (room, enforced, actor, fallback = 'full') =>
  d.rows.find((r) => r.room === room && r.enforced === enforced && r.actor === actor && r.fallback === fallback);
const can = (bits, name) => (bits & d.bits[name]) === d.bits[name];

// Expected role per actor in the project room.
const roleOf = {
  admin: 'admin', ncAdmin: 'admin', chair: 'chair', chairWithoutActive: 'observer', active: 'active',
  observer: 'observer', nonMember: 'observer', otherProjectChair: 'observer', guest: 'observer', groupsRow: 'observer',
};
const ACTORS = Object.keys(roleOf);

test('the literal bits match Talk 24.0.3', options, () => {
  assert.deepEqual(d.bits, {
    callStart: 2, callJoin: 4, lobbyIgnore: 8, audio: 16, video: 32, screen: 64, chat: 128, react: 256,
    maxDefault: 510, activeBits: 500, chairBits: 502,
  });
});

test('enforced project room: full matrix', options, () => {
  for (const actor of ACTORS) {
    for (const fb of ['full', 'noJoin']) {
      const row = find('project', true, actor, fb);
      const where = `${actor}/${fb}`;
      assert.equal(row.upstream, false, where);
      assert.equal(row.tier, roleOf[actor], where);
      const p = row.permissions;
      const role = roleOf[actor];
      assert.equal(row.moderator, role === 'admin', `moderate ${where}`);
      assert.equal(can(p, 'chat'), role !== 'observer', `chat ${where}`);
      assert.equal(can(p, 'react'), role !== 'observer', `react ${where}`);
      assert.equal(can(p, 'callStart'), role === 'admin' || role === 'chair', `startCall ${where}`);
      for (const pub of ['audio', 'video', 'screen']) {
        assert.equal(can(p, pub), role !== 'observer', `${pub} ${where}`);
      }
      const joins = role === 'observer' ? fb === 'full' : true;
      assert.equal(can(p, 'callJoin'), joins, `joinCall ${where}`);
      if (role === 'observer') assert.equal(p, fb === 'full' ? 4 : 0, `observer bits ${where}`);
    }
  }
  assert.equal(find('project', true, 'admin').permissions, 510);
  assert.equal(find('project', true, 'chair').permissions, 502);
  assert.equal(find('project', true, 'active').permissions, 500);
});

test('active members cannot start calls, chairs can, neither moderates', options, () => {
  assert.equal(can(find('project', true, 'active').permissions, 'callStart'), false);
  assert.equal(can(find('project', true, 'chair').permissions, 'callStart'), true);
  assert.equal(find('project', true, 'chair').moderator, false);
  assert.equal(find('project', true, 'chairWithoutActive').tier, 'observer');
});

test('upstream behaviour in non-project rooms, public rooms and with the switch off', options, () => {
  for (const actor of ACTORS) {
    for (const fb of ['full', 'noJoin']) {
      for (const room of ['nonProject', 'public']) {
        assert.equal(find(room, true, actor, fb).upstream, true, `${room}/${actor}`);
        assert.equal(find(room, true, actor, fb).permissions, null);
      }
      for (const room of ['project', 'nonProject', 'public']) {
        const row = find(room, false, actor, fb);
        assert.equal(row.upstream, true, `off ${room}/${actor}`);
        assert.equal(row.permissions, null);
        assert.equal(row.moderator, null);
        assert.equal(row.tier, null);
      }
    }
  }
  assert.equal(d.rows.length, 3 * 2 * ACTORS.length * 2);
});

test('failure cases fail closed for every actor in every room', options, () => {
  for (const f of d.failures.filter((x) => x.case === 'mapNull' || x.case === 'mapNullPublicToken')) {
    assert.equal(f.decision.moderator, false);
    assert.equal(f.decision.tier, 'observer');
    assert.equal(f.decision.permissions, f.fallback & 4);
  }
  const nullMap = d.failures.filter((x) => x.case === 'mapNull');
  assert.ok(nullMap.length >= 4);
  assert.ok(nullMap.every((f) => f.slugs === null));
  const role = d.failures.find((x) => x.case === 'roleNull');
  assert.deepEqual(role.decision, { permissions: 4, moderator: false, tier: 'observer' });
  assert.equal(d.failures.find((x) => x.case === 'switchOffMapNull').decision, null);
});

test('policy helpers', options, () => {
  assert.deepEqual(d.helpers.slugs, {
    'proj-demo': 'demo', 'PROJ-Demo': 'demo', 'proj-superadmin': null, 'proj-': null, 'proj--x': null,
    'chair-demo': null, 'tier-active-demo': null, 'proj-a-b-2': 'a-b-2',
  });
  assert.deepEqual(d.helpers.roomMap, { 7: ['alpha', 'zeta'], 9: ['beta'] });
  assert.deepEqual(d.helpers.multiSlugRole, {
    chairOfSecond: 'chair', activeFirstChairSecond: 'chair', chairWithoutActiveInSlug: 'active',
    caseInsensitive: 'chair', chairOfUnrelated: 'observer',
  });
  assert.deepEqual(d.helpers.sidebar, {
    adminOut: true, chairOut: true, activeOut: true, observerOut: false, nullOut: false,
    observerIn: true, nullIn: true, unknownOut: false,
  });
  assert.deepEqual(d.helpers.slugsForRoom, { missing: [], present: ['a'], public: [], nullMap: null });
});

test('optional: policy bits equal the upstream Attendee constants', { skip: !process.env.SPREED_SOURCE }, () => {
  const src = fs.readFileSync(path.join(process.env.SPREED_SOURCE, 'lib/Model/Attendee.php'), 'utf8');
  const bit = (name) => Number(src.match(new RegExp(`PERMISSIONS_${name}\\s*=\\s*(\\d+)`))[1]);
  assert.equal(bit('CALL_START'), 2);
  assert.equal(bit('CALL_JOIN'), 4);
  assert.equal(bit('CHAT'), 128);
  assert.equal(bit('REACT'), 256);
  // Upstream defines MAX_DEFAULT as an OR of the eight bits, not a literal.
  const all = ['CALL_START', 'CALL_JOIN', 'LOBBY_IGNORE', 'PUBLISH_AUDIO', 'PUBLISH_VIDEO', 'PUBLISH_SCREEN', 'CHAT', 'REACT'];
  assert.equal(all.reduce((acc, n) => acc | bit(n), 0), 510);
  const maxDef = src.match(/PERMISSIONS_MAX_DEFAULT[^;]*;/)[0];
  for (const n of all) assert.match(maxDef, new RegExp(`self::PERMISSIONS_${n}\\b`));
});

// ---- static checks (always run) ----
const patch = read('patches/0016-project-tier-permissions.patch');

test('0016 delegates Participant permissions to the resolver and nothing else', () => {
  assert.match(patch, /ProjectTierResolver::decisionFor/);
  assert.equal((patch.match(/\(\$d = \$this->commonsDecision\(\)\) !== null/g) || []).length, 2);
  assert.match(patch, /return \$d\['moderator'\]/);
  assert.match(patch, /return \$d\['permissions'\]/);
  assert.match(patch, /'commonsProjectRoom' => false/);
  assert.match(patch, /ProjectTierResolver::isEnforcedProjectRoom/);
  assert.match(patch, /'commonsTier' => ProjectTierResolver::sidebarTier/);
  for (const ev of ['AttendeesAddedEvent', 'AttendeesRemovedEvent', 'AttendeeRemovedEvent', 'RoomDeletedEvent']) {
    assert.match(patch, new RegExp(`registerEventListener\\(${ev}::class, ProjectRoomMapListener::class\\)`));
  }
  assert.doesNotMatch(patch, /getParticipantsForRoom|PERMISSIONS_MAX_DEFAULT;/);
});

test('the superseded tier patch is gone and no patch loads attendees per room', () => {
  assert.equal(fs.existsSync(path.join(root, 'patches/0013-project-tier-participant-list.patch')), false);
  assert.equal(fs.existsSync(path.join(root, 'tests/php/project-tier-permissions.php')), false);
  for (const f of fs.readdirSync(path.join(root, 'patches')).filter((n) => n.endsWith('.patch'))) {
    assert.doesNotMatch(read(`patches/${f}`), /^\+.*getParticipantsForRoom/m, f);
  }
});

test('the resolver reads the switch first and stays free of per-attendee lookups', () => {
  const resolver = read('overlay/lib/Commons/ProjectTierResolver.php');
  assert.match(resolver, /decisionFor[\s\S]{0,200}if \(!self::enforced\(\)\) \{\s*return null;/);
  assert.match(resolver, /'tier_enforcement'/);
  assert.match(resolver, /createDistributed\('commons_tier'\)/);
  assert.doesNotMatch(resolver, /getParticipantsForRoom|isInGroup\(/);
});

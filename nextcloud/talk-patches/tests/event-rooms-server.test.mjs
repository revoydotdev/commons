// 0021-event-rooms-server.patch: EventRooms parsing/decisions (real PHP via tests/php/event-rooms.php)
// plus static assertions on the patch and the overlay class. Skips without php/docker unless CI or
// COMMONS_REQUIRE_PHP is set, like project-tier-permissions.test.mjs.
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
  const args = ['tests/php/event-rooms.php'];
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
    assert.fail(`neither php nor docker could run the EventRooms harness: ${run.missing}`);
  });
}
const options = { skip: run.missing && !required ? `no php or docker: ${run.missing}` : false };
const d = run.data;
const keys = (o) => Object.keys(o);

test('a valid config parses to main => ordered siblings', options, () => {
  assert.deepEqual(d.parse.valid, { kukhd5h7: ['d6zwjtd2', 't4e8h7he', 'g5z96bbj'] });
  assert.deepEqual(d.parse.order.aaaa1111, ['zzzz9999', 'bbbb2222', 'mmmm5555'], 'config order is kept');
  assert.deepEqual(d.parse.numericMain, { 12345678: ['87654321'] }, 'all-digit tokens are valid');
});

test('invalid JSON, non-object, empty and missing config turn the feature off', options, () => {
  for (const k of ['invalidJson', 'empty', 'null', 'list', 'scalar', 'emptyObject']) {
    assert.deepEqual(keys(d.parse[k]), [], k);
  }
});

test('main listed as its own sibling is dropped; a set with nothing else is dropped', options, () => {
  assert.deepEqual(d.parse.mainAlsoSibling, { kukhd5h7: ['d6zwjtd2'] });
  assert.deepEqual(keys(d.parse.onlyMainAsSibling), []);
});

test('a token in two sets: the first set wins', options, () => {
  assert.deepEqual(d.parse.twoSetsSharedSibling, { aaaa1111: ['bbbb2222', 'cccc3333'], dddd4444: ['eeee5555'] });
  // second set loses its claimed sibling; here that leaves it with eeee5555 only
  assert.deepEqual(d.parse.twoSetsSharedMain, { aaaa1111: ['bbbb2222'] }, 'a main claimed earlier drops the later set whole');
});

test('empty siblings, non-list siblings and malformed tokens are dropped', options, () => {
  assert.deepEqual(keys(d.parse.emptySiblings), []);
  assert.deepEqual(keys(d.parse.siblingsNotList), []);
  assert.deepEqual(d.parse.badTokens, { aaaa1111: ['bbbb2222'] });
  assert.deepEqual(d.parse.duplicateSibling, { aaaa1111: ['bbbb2222', 'cccc3333'] });
});

test('findSet: a room belongs to a set as main or sibling, otherwise null', options, () => {
  assert.equal(d.find.main.main, 'aaaa1111');
  assert.equal(d.find.sibling.main, 'aaaa1111');
  assert.deepEqual(d.find.secondSetSibling, { main: 'dddd4444', siblings: ['eeee5555'] });
  assert.equal(d.find.outside, null);
  assert.equal(d.find.emptyConfig, null);
});

test('entries: main first, then siblings in order, rooms that no longer exist skipped', options, () => {
  assert.deepEqual(d.entries.full, [
    { token: 'aaaa1111', name: 'Main', main: true },
    { token: 'bbbb2222', name: 'Room 2', main: false },
    { token: 'dddd4444', name: 'Room 4', main: false },
  ]);
  assert.deepEqual(d.entries.noneExist, []);
});

test('mayReenter is true only for a guest attendee whose id matches, in an event set', options, () => {
  assert.equal(d.mayReenter.guestMatch, true);
  for (const k of Object.keys(d.mayReenter).filter((x) => x !== 'guestMatch')) {
    assert.equal(d.mayReenter[k], false, k);
  }
});

// ---- static assertions on the patch and overlay (no PHP needed)
const patch = read('patches/0021-event-rooms-server.patch');
const klass = read('overlay/lib/Commons/EventRooms.php');
const added = (file) => {
  const start = patch.indexOf(`diff --git a/${file} `);
  assert.ok(start >= 0, `patch touches ${file}`);
  const next = patch.indexOf('\ndiff --git ', start + 1);
  return patch.slice(start, next < 0 ? undefined : next);
};

test('series lists 0021 and the patch touches exactly the expected PHP files', () => {
  assert.match(read('patches/series'), /^0021-event-rooms-server\.patch$/m);
  const files = [...patch.matchAll(/^diff --git a\/(\S+) /gm)].map((m) => m[1]).sort();
  assert.deepEqual(files, [
    'lib/Controller/PageController.php', 'lib/Controller/RoomController.php',
    'lib/Service/RoomFormatter.php', 'lib/TalkSession.php',
  ]);
});

test('joinRoom bypass: guests only, event-set rooms only, attendee must exist as a guests row', () => {
  const rc = added('lib/Controller/RoomController.php');
  // guest only: no logged-in user, not an email guest, not federated, no live previous session
  assert.match(rc, /\$this->userId === null/);
  assert.match(rc, /\$authenticatedEmailGuest === null/);
  assert.match(rc, /!\$room->isFederatedConversation\(\)/);
  assert.match(rc, /!\$result\['result'\]/, 'only reached when verifyPassword failed');
  // the ids come from this PHP session and are resolved by EventRooms::guestReentry
  assert.match(rc, /getGuestActorIdForRoom\(\$token\)/);
  assert.match(rc, /EventRooms::guestReentry\(\$room, \$commonsActorIds, \$this->participantService\)/);
  // password is only marked verified when a participant came back
  assert.match(rc, /if \(\$commonsReentry instanceof Participant\) \{[\s\S]*?\$result\['result'\] = true;/);

  // the class enforces event-set, public room, attendee exists, actorType guests, same actor id, same room
  assert.match(klass, /Room::TYPE_PUBLIC/);
  assert.match(klass, /self::setFor\(\$room->getToken\(\)\);\s*if \(\$set === null\) \{\s*return null;/);
  assert.match(klass, /getParticipantByActor\(\$room, Attendee::ACTOR_GUESTS, \$actorId\)/);
  assert.match(klass, /catch \(ParticipantNotFoundException\)/);
  assert.match(klass, /\$attendeeActorType === 'guests'/);
  assert.match(klass, /hash_equals\(\$sessionActorId, \$attendeeActorId\)/);
  assert.match(klass, /\$attendee->getRoomId\(\) === \$room->getId\(\)/);
});

test('the page gate uses the same helper and only inside guestEnterRoom', () => {
  const pc = added('lib/Controller/PageController.php');
  assert.match(pc, /EventRooms::guestReentry\(\$room, \$this->talkSession->getGuestActorIdsForRoomInAnyTab\(\$token\), \$this->participantService\)/);
  assert.match(pc, /\$room->hasPassword\(\) && !\$commonsReentry/);
  // the logged-in branch (pageHandler's USER_SELF_JOINED gate) is untouched
  assert.equal((pc.match(/^@@/gm) || []).length, 1, 'one hunk only');
  assert.doesNotMatch(pc, /requirePassword/);
});

test('no lobby or permission logic is touched by the patch', () => {
  const code = patch.split('\n').filter((l) => /^[+-]/.test(l) && !/^[+-]\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  assert.doesNotMatch(code, /lobby|Lobby|PERMISSIONS_LOBBY_IGNORE|getPermissions/);
});

test('commonsEventRooms: default [] on every path, filled only after the lobby return', () => {
  const rf = added('lib/Service/RoomFormatter.php');
  assert.match(rf, /\+\t\t\t'commonsEventRooms' => \[\],/);
  const fill = rf.indexOf("$roomData['commonsEventRooms'] = EventRooms::payloadFor($room);");
  const anchor = rf.indexOf("$roomData['commonsProjectRoom'] = ProjectTierResolver::isEnforcedProjectRoom($room);");
  assert.ok(anchor > 0 && fill > anchor, 'filled right after commonsProjectRoom, i.e. after the lobby early return');
  assert.equal((rf.match(/payloadFor/g) || []).length, 1, 'exactly one place fills it');
});

test('the config key and the JSON-object contract are documented in the class', () => {
  assert.match(klass, /CONFIG_KEY = 'commons_event_rooms'/);
});

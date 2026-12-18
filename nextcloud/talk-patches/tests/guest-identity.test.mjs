// 0085-guest-identity-survives-reloads.patch: GuestIdentity sign/verify (real PHP via
// tests/php/guest-identity.php) plus static assertions on the patch. Skips without php/docker unless CI
// or COMMONS_REQUIRE_PHP is set, like event-rooms-server.test.mjs.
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
  const args = ['tests/php/guest-identity.php'];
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
    assert.fail(`neither php nor docker could run the GuestIdentity harness: ${run.missing}`);
  });
}
const options = { skip: run.missing && !required ? `no php or docker: ${run.missing}` : false };
const d = run.data;
const actor = '96c71081c21826a93aad95a48dad46723ef67a06';

test('cookie name is per room and only for valid tokens', options, () => {
  assert.equal(d.cookieName, 'commons_guest_kukhd5h7');
  assert.deepEqual(d.cookieNameBad, [null, null, null]);
});

test('a signed value round-trips to the actor id until 30 days have passed', options, () => {
  assert.match(d.signed, /^[0-9a-f]{40}\.\d+\.[0-9a-f]{64}$/);
  assert.equal(d.roundTrip, actor);
  assert.equal(d.nearExpiry, actor);
  assert.equal(d.expired, null);
  assert.equal(d.futureSkewOk, actor);
  assert.equal(d.futureTooFar, null);
  assert.equal(d.withPassword, actor);
});

test('another room, another secret, a changed password or a tampered field is refused', options, () => {
  for (const k of ['otherRoom', 'otherSecret', 'passwordChanged', 'swappedActor', 'tamperedTime']) {
    assert.equal(d[k], null, k);
  }
});

test('malformed values and an empty instance secret are refused; sign rejects bad input', options, () => {
  assert.deepEqual(d.garbage, Array(d.garbage.length).fill(null));
  assert.deepEqual(d.emptySecret, [null, null]);
  assert.deepEqual(d.signRejects, [null, null, null]);
});

const patch = read('patches/0085-guest-identity-survives-reloads.patch');
const overlay = read('overlay/lib/Commons/GuestIdentity.php');

test('joinRoom reclaims before the password check and only for anonymous guests without a session guest', () => {
  const reclaim = patch.indexOf('GuestIdentity::reclaim(');
  const password = patch.indexOf(' 		$headers = [];');
  assert.ok(reclaim > 0 && password > reclaim, 'reclaim hunk sits above the password block');
  assert.match(patch, /\+\t\tif \(\$this->userId === null && \$authenticatedEmailGuest === null && !\(\$previousParticipant instanceof Participant\)\) \{/);
});

test('a banned reclaimed identity is refused with the upstream ban error', () => {
  assert.match(patch, /\+\t\t\tif \(\$commonsReclaim === \\OCA\\Talk\\Commons\\GuestIdentity::RECLAIM_BANNED\) \{/);
  assert.match(patch, /\+\t\t\t\t\t'error' => 'ban',/);
  assert.match(overlay, /\$bans->isActorBanned\(\$room, Attendee::ACTOR_GUESTS, \$actorId\)/);
});

test('the cookie is attached to the successful join response for anonymous guests only', () => {
  assert.match(patch, /\+\t\t\t\\OCA\\Talk\\Commons\\GuestIdentity::attachCookie\(\$response, \$room, \$participant\);/);
  assert.match(overlay, /Room::TYPE_PUBLIC/);
  assert.match(overlay, /hash_equals\(/);
  assert.match(overlay, /getSystemValueString\('secret', ''\)/);
});

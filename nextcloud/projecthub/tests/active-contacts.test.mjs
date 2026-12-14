// Per-working-group "Active members" address books: pure logic via php (or docker), and
// source assertions for the service, job, command and info.xml registration.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const hasPhp = spawnSync('php', ['-v']).status === 0;
const hasDocker = !hasPhp && spawnSync('docker', ['version']).status === 0;
const harness = 'tests/php/active-contacts-harness.php';
const runPhp = () => {
  const [cmd, args] = hasPhp
    ? ['php', [harness]]
    : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, '-w', '/a', 'php:8.3-cli-alpine', 'php', harness]];
  return JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
};

const phpTest = (name, fn) => {
  if (!hasPhp && !hasDocker) {
    test.skip(`${name} (php and docker unavailable)`, () => {});
    return;
  }
  test(name, () => fn(runPhp()));
};

phpTest('slug comes only from plain proj-* groups, never legacy-superadmin', (r) => {
  assert.deepEqual(r.slug, ['podcast-working-group', null, null, null]);
});

phpTest('book uri is ph-active-<slug>; only well-formed ph-active- uris are owned', (r) => {
  assert.deepEqual(r.bookUri, ['ph-active-foo', true, false, false]);
});

phpTest('displayname is "<collective name> – Active members" with an en dash', (r) => {
  assert.equal(r.display, 'Podcast Working Group – Active members');
});

phpTest('vCard 4.0 holds only UID and FN, never an EMAIL (email is admin-only)', (r) => {
  assert.equal(r.vcard, 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:ph-zizi\r\nFN:Zizi Ex\r\nEND:VCARD\r\n');
});

phpTest('card UID maps back to the local uid; other UIDs do not', (r) => {
  assert.deepEqual(r.uidFromCard, ['zizi', 'ana.b', null, null, null]);
});

phpTest('vCard text is escaped', (r) => {
  assert.match(r.vcardEscaped, /FN:Ana\\, B\\; C\\\\D\r\n/);
  assert.doesNotMatch(r.vcardEscaped, /EMAIL/);
});

phpTest('vCard without a name falls back to the uid', (r) => {
  assert.equal(r.vcardNoName, 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:ph-nomail\r\nFN:nomail\r\nEND:VCARD\r\n');
});

phpTest('card uris are ph-<uid>.vcf and desired cards are sorted', (r) => {
  assert.deepEqual(r.cardUris, ['ph-ana.b.vcf', 'ph-nomail.vcf', 'ph-zizi.vcf']);
});

phpTest('diff: identical books need no writes', (r) => {
  assert.deepEqual(r.diffSame, { create: [], update: [], delete: [] });
});

phpTest('diff: creates missing, updates changed, deletes people no longer active', (r) => {
  assert.deepEqual(r.diffDrift, {
    create: ['ph-nomail.vcf'],
    update: ['ph-zizi.vcf'],
    delete: ['ph-former.vcf'],
  });
});

phpTest('diff: empty book gets every card created; no active members deletes all', (r) => {
  assert.deepEqual(r.diffEmpty.create, r.cardUris);
  assert.deepEqual(r.diffAllGone.delete, ['ph-ana.b.vcf', 'ph-zizi.vcf', 'ph-former.vcf']);
});

phpTest('readers are the active tier and org-admins, as groups', (r) => {
  assert.deepEqual(r.readers, ['principals/groups/tier-active-foo', 'principals/groups/org-admins']);
});

phpTest('share plan removes a read-write share and any non-reader, then adds the readers read-only', (r) => {
  assert.deepEqual(r.planRemove, ['principal:principals/groups/chair-foo', 'principal:principals/groups/legacy-superadmin']);
  // A legacy-superadmin share (read-write here) is removed; org-admins is added read-only.
  assert.deepEqual(r.planAdd, ['principal:principals/groups/org-admins']);
  assert.deepEqual(r.planAddReadOnly, [true]);
});

phpTest('share plan from nothing adds both readers and removes nothing', (r) => {
  assert.deepEqual(r.planEmpty.remove, []);
  assert.equal(r.planEmpty.add.length, 2);
});

phpTest('share plan is a no-op when shares already match exactly', (r) => {
  assert.deepEqual(r.planNoop, { add: [], remove: [] });
});

phpTest('group ids are url-encoded in principal uris', (r) => {
  assert.equal(r.encodedGroup, 'principals/groups/a+b');
});

test('job is hourly, read-only sync, and registered in info.xml', () => {
  const job = read('lib/BackgroundJob/SyncActiveContacts.php');
  assert.match(job, /setInterval\(3600\)/);
  assert.match(job, /->syncAll\(\)/);
  const info = read('appinfo/info.xml');
  assert.match(info, /<job>OCA\\ProjectHub\\BackgroundJob\\SyncActiveContacts<\/job>/);
  assert.match(info, /<command>OCA\\ProjectHub\\Command\\SyncActiveContacts<\/command>/);
});

test('occ command is named projecthub:contacts:sync with --group and --dry-run', () => {
  const cmd = read('lib/Command/SyncActiveContacts.php');
  assert.match(cmd, /setName\('projecthub:contacts:sync'\)/);
  assert.match(cmd, /'group'/);
  assert.match(cmd, /'dry-run'/);
});

test('service reads the owner from app config, defaulting to org-contacts, and warns when missing', () => {
  const svc = read('lib/Service/ActiveContactsService.php');
  assert.match(svc, /getAppValue\('projecthub', 'contacts_owner', ActiveContactsPolicy::DEFAULT_OWNER\)/);
  assert.match(read('lib/Service/ActiveContactsPolicy.php'), /DEFAULT_OWNER = 'org-contacts'/);
  assert.match(svc, /userExists\(\$owner\)/);
  assert.match(svc, /logger->warning/);
});

test('service shares the book read-only through updateShares and never leaves extra readers', () => {
  const svc = read('lib/Service/ActiveContactsService.php');
  assert.match(svc, /->updateShares\(\$shareable, \[\], \$plan\['remove'\]\)/);
  assert.match(svc, /->updateShares\(\$shareable, \$plan\['add'\], \[\]\)/);
  assert.match(read('lib/Service/ActiveContactsPolicy.php'), /'readOnly' => true/);
  assert.doesNotMatch(svc, /readOnly' => false/);
});

test('service uses the CardDavBackend calls verified against Nextcloud 34', () => {
  const svc = read('lib/Service/ActiveContactsService.php');
  for (const call of ['createAddressBook', 'updateAddressBook', 'getAddressBooksByUri', 'getAddressBooksForUser',
    'getAddressBookById', 'deleteAddressBook', 'getCards', 'createCard', 'updateCard', 'deleteCard', 'getShares']) {
    assert.match(svc, new RegExp(`backend->${call}\\(`), call);
  }
});

test('service only prunes books it owns (ph-active-*)', () => {
  const svc = read('lib/Service/ActiveContactsService.php');
  assert.match(svc, /slugFromBookUri\(\$uri\)/);
});

test('contacts menu: info.xml registers MessageProvider; members get Message only, admins also Email', () => {
  assert.match(read('appinfo/info.xml'), /<contactsmenu>\s*<provider>OCA\\ProjectHub\\ContactsMenu\\MessageProvider<\/provider>/);
  const src = read('lib/ContactsMenu/MessageProvider.php');
  assert.match(src, /uidFromCardUid\(\$entry->getProperty\('UID'\)\)/);
  assert.match(src, /'spreed\.Page\.index'\) \. '\?callUser='/);
  // The email action sits behind the global-admin check, after the early return.
  const gate = src.indexOf('GlobalAdmins::isMemberVia($viewer->getUID()');
  assert.ok(gate > 0 && gate < src.indexOf('newEMailAction'));
  // isAdmin() also admits the break-glass `admin` account, so it must not gate email.
  assert.doesNotMatch(src, /->isAdmin\(/);
  assert.doesNotMatch(read('lib/Service/ActiveContactsService.php'), /getSystemEMailAddress|getEMailAddress/);
});

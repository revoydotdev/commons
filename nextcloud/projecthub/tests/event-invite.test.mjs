// Invitees on an existing Calendar-tab event (1.42.0), Nextcloud side: static checks over the
// controller, route and service, plus the pure EventInvitePolicy rules run under php or the
// php:8.3-cli-alpine image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const ctrl = read('lib/Controller/EventNoticeController.php');
const svc = read('lib/Service/EventNoticeService.php');
const members = read('lib/Service/MembersService.php');
const book = read('lib/Contacts/ExactMatchAddressBook.php');
const app = read('lib/AppInfo/Application.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) (?:static )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

function runPhp() {
  const args = ['tests/php/event-invite-harness.php'];
  let r = spawnSync('php', args, { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', ...args], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('route: POST /api/p/{id}/event-invite/addresses', () => {
  assert.match(routes, /'name' => 'eventNotice#addresses', 'url' => '\/api\/p\/\{id\}\/event-invite\/addresses', 'verb' => 'POST'/);
});

test('controller: logged-in members only, CSRF-checked, rate limited, membership before lookup', () => {
  const start = ctrl.indexOf('function addresses(');
  const head = ctrl.slice(ctrl.lastIndexOf('*/', start), start);
  assert.match(head, /#\[NoAdminRequired\]/);
  assert.match(head, /#\[UserRateLimit\(/);
  assert.doesNotMatch(head, /NoCSRFRequired|PublicPage/);
  const body = methodBody(ctrl, 'addresses');
  assert.ok(body.indexOf('$this->project($id)') >= 0);
  assert.ok(body.indexOf('$this->project($id)') < body.indexOf('$this->notices->addresses('));
  assert.match(methodBody(ctrl, 'project'), /requireMember/);
});

test('service: validates uids and calendar write access before reading any address', () => {
  const body = methodBody(svc, 'addresses');
  const first = (s) => body.indexOf(s);
  assert.ok(first('EventInvitePolicy::requestedUids(') >= 0);
  assert.ok(first('EventInvitePolicy::requestedEmails(') > first('EventInvitePolicy::requestedUids('));
  assert.ok(first('$this->requireEditableCalendar($actor, $c)') > first('EventInvitePolicy::requestedEmails('));
  assert.ok(first('validAddress(') > first('$this->requireEditableCalendar('), 'no address before the permission check');
  assert.ok(first('getByEmail(') > first('$this->requireEditableCalendar('));
  const guard = methodBody(svc, 'requireEditableCalendar');
  assert.match(guard, /PERMISSION_UPDATE/);
  assert.match(guard, /PERMISSION_CREATE/);
  // An address request resolves only a whole, matching, enabled account address.
  assert.match(body, /ExactContactPolicy::sameAddress\(\$user->getEMailAddress\(\), \$email\)/);
  assert.match(body, /\$user->isEnabled\(\)/);
  // Addresses only for allowed users among the requested uids.
  // 1.42.1: the caller can edit the calendar, so anyone they found may be invited.
  assert.match(body, /\$this->allowedUsers\(\$actor, \$c, \$requested, true\)/);
  assert.match(body, /EventInvitePolicy::shape\(\$requested, \$resolved\)/);
  assert.doesNotMatch(body, /searchPeople|chairsAndActive/);
});

test('send and addresses share one rule (allowedUsers -> EventInvitePolicy::mayInvite)', () => {
  assert.match(methodBody(svc, 'send'), /\$this->allowedUsers\(\$actor, \$c, \$uids\)/);
  const allowed = methodBody(svc, 'allowedUsers');
  assert.match(allowed, /EventInvitePolicy::mayInvite\(/);
  assert.match(allowed, /\$this->canSearch\(\$actor, \$group\)/);
});

test('search: chairs/active/admins, or anyone who can edit the calendar, search by any part (1.42.1)', () => {
  const body = methodBody(svc, 'search');
  assert.match(body, /if \(!\$this->canSearch\(/);
  assert.equal(body.indexOf("throw new EventNoticeException('only chairs"), -1);
  const guard = body.indexOf('$this->requireEditableCalendar($uid, $c)');
  assert.ok(guard > 0, 'non-searchers must be able to edit the calendar');
  assert.ok(body.indexOf('$this->members->searchPeople($q)') > guard);
  // The address is only echoed for a whole-address match.
  assert.match(body, /ExactContactPolicy::sameAddress\(\$email, \$q\)/);
  assert.match(body, /\$m\['email'\] = \$email/);
});

test('searchPeople: exact user id first; whole address via getByEmail; names never match on email', () => {
  const body = methodBody(members, 'searchPeople');
  assert.ok(body.indexOf('$this->users->get($q)') > body.indexOf('getByEmail'), 'uid lookup after the email branch returns');
  assert.match(body, /strcasecmp\(\$exact->getUID\(\), \$q\) === 0/);
  assert.match(body, /FILTER_VALIDATE_EMAIL/);
  // 1.42.1: any part of the display name or address, from account data, case-insensitive and escaped.
  assert.match(body, /\$this->accountsMatching\(\$q, /);
  const acc = methodBody(members, 'accountsMatching');
  assert.match(acc, /escapeLikeParameter\(/);
  assert.match(acc, /iLike\('value'/);
  assert.match(acc, /\['displayname', 'email'\]/);
  assert.match(acc, /setMaxResults\(\$limit\)/);
});

test('people address book: partial search only for name/address searches, through searchPeople (1.42.1)', () => {
  const search = methodBody(book, 'search');
  assert.ok(search.indexOf('$this->session->getUser()') < search.indexOf('searchPeople('), 'session check first');
  assert.match(search, /array_intersect\(\$props, \['FN', 'EMAIL'\]\)/);
  assert.match(search, /\$this->members->searchPeople\(\$partial, \$limit\)/);
});

test('people address book: registered lazily, not the system book, signed-in users only, exact only', () => {
  assert.match(app, /->register\(static function \(IContactsManager \$cm\)/);
  assert.match(app, /registerAddressBook\(\$container->get\(ExactMatchAddressBook::class\)\)/);
  assert.match(methodBody(book, 'isSystemAddressBook'), /return false;/);
  assert.match(methodBody(book, 'isShared'), /return false;/);
  assert.match(methodBody(book, 'getPermissions'), /PERMISSION_READ;/);
  assert.doesNotMatch(book, /isLocalSystemBook/);
  const search = methodBody(book, 'search');
  assert.ok(search.indexOf('$this->session->getUser()') < search.indexOf('ExactContactPolicy::terms('), 'session check first');
  assert.match(search, /ExactContactPolicy::sameAddress\(\$user->getEMailAddress\(\), \$terms\['email'\]\)/);
  assert.match(search, /ExactContactPolicy::sameUid\(\$user->getUID\(\), \$terms\['uid'\]\)/);
  assert.match(search, /count\(\$out\) >= \$limit/);
  // No enumeration path: never the user manager's search, display-name lookup or a group listing.
  assert.doesNotMatch(book, /->search\(\$|searchDisplayName|getUsers\(|callForAllUsers/);
});

test('requestedUids: a de-duplicated list of at most 50 valid user ids', opts, () => {
  const u = out.uids;
  assert.deepEqual(u.plain, ['ana', 'bea']);
  assert.deepEqual(u.dedupe, ['Ana', 'bea']);
  assert.deepEqual(u.empty, []);
  for (const k of ['notList', 'notArray', 'nonString', 'blank', 'badChars', 'tooLong', 'fiftyOne']) {
    assert.match(String(u[k]), /^400:/, k);
  }
  assert.equal(u.fifty, 50);
  assert.equal(u.fiftyOneDupes, 50);
});

test('mayInvite: searchers pick anyone; others only members and offered people; never self or disabled', opts, () => {
  assert.deepEqual(out.may, {
    searcherAnyone: true,
    observerMember: true,
    observerOffered: true,
    observerOutsider: false,
    disabled: false,
    self: false,
  });
});

test('shape: addresses only for requested, allowed uids with a usable address', opts, () => {
  assert.deepEqual(out.shape.mixed, {
    people: [
      { uid: 'ana', displayName: 'Ana', email: 'ana@example.org' },
      { uid: 'bea', displayName: 'Bea', email: 'bea@example.org' },
    ],
    unresolved: ['cyd', 'dee', 'eve'],
  });
});

test('requestedEmails/isEmail: whole addresses only, de-duplicated, counted with the uids', opts, () => {
  const e = out.emails;
  assert.deepEqual(e.plain, ['Ana@Example.org', 'bea@example.org']);
  for (const k of ['partial', 'name', 'notList', 'withUids']) assert.match(String(e[k]), /^400:/, k);
  assert.deepEqual(e.isEmail, [true, true, false, false, false, false]);
});

test('ExactContactPolicy: exact address or user id terms, never an empty, wildcard or partial term (partial search is MembersService::searchPeople)', opts, () => {
  const t = out.contact.terms;
  // A whole address is also a valid user id (accounts may be named by their address); results are de-duplicated by UID.
  assert.deepEqual(t.email, { email: 'Alex@Example.org', uid: 'Alex@Example.org' });
  assert.deepEqual(t.uid, { email: null, uid: 'admin2' });
  assert.deepEqual(t.emailNotSearched, { email: null, uid: null });
  assert.deepEqual(t.uidNotSearched, { email: null, uid: null });
  assert.deepEqual(t.lowercaseProps, { email: null, uid: 'admin2' });
  for (const k of ['empty', 'spaces', 'wildcard', 'percent', 'partialEmail', 'notString', 'badProps']) {
    assert.equal(t[k].email, null, k);
    if (k !== 'partialEmail') assert.equal(t[k].uid, null, k);
  }
  assert.deepEqual(out.contact.sameAddress, [true, false, false, false, false]);
  assert.deepEqual(out.contact.sameUid, [true, false, false]);
  assert.deepEqual(out.contact.row, {
    UID: 'admin2', FN: 'Alex Example', EMAIL: ['alex@example.org'],
    PHOTO: 'VALUE=uri:https://cloud.example.org/avatar/admin2/64',
  });
  assert.deepEqual(out.contact.rowNoPhoto, { UID: 'admin2', FN: 'admin2', EMAIL: ['alex@example.org'] });
  assert.deepEqual(out.contact.limit, [10, 1, 10, 0, 10, 10]);
});

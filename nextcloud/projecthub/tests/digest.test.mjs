// Daily digest collector + internal API (spec project-notifications WP 1-B):
// static checks over the PHP source, plus the pure DigestPolicy / InternalHmac
// rules run under php or the php:8.3-cli-alpine image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const app = read('lib/AppInfo/Application.php');
// The guard lives in the shared base (WP 3-A moved it there unchanged); the
// notify controller supplies notify_secret and email_mode.
const notifyCtrl = read('lib/Controller/NotifyInternalController.php');
const baseCtrl = read('lib/Controller/InternalApiController.php');
const ctrl = `${notifyCtrl}\n${baseCtrl}`;
const collector = read('lib/Service/DigestCollector.php');
const hmac = read('lib/Service/InternalHmac.php');
const provider = read('lib/Service/EmailLevelProvider.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) (?:static )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

test('collector supplies participateUrl for observed projects only, from PublicLinks', () => {
  const body = methodBody(collector, 'collect');
  assert.match(body, /'observing' => \$observing/);
  assert.match(body, /'participateUrl' => \$observing \? \$this->projectUrl\(\$id\) : null/);
  assert.match(methodBody(collector, 'projectUrl'), /\$this->links->projectUrl\(\$id\)/);
});

const ACTIONS = ['digestRecipients', 'digestCollect', 'prefs', 'health'];

test('routes: the four internal endpoints, POST except the GET health probe', () => {
  assert.match(routes, /'name' => 'notifyInternal#digestRecipients', 'url' => '\/internal\/notify\/digest\/recipients', 'verb' => 'POST'/);
  assert.match(routes, /'name' => 'notifyInternal#digestCollect', 'url' => '\/internal\/notify\/digest\/collect', 'verb' => 'POST'/);
  assert.match(routes, /'name' => 'notifyInternal#prefs', 'url' => '\/internal\/notify\/prefs', 'verb' => 'POST'/);
  assert.match(routes, /'name' => 'notifyInternal#health', 'url' => '\/internal\/notify\/health', 'verb' => 'GET'/);
});

test('every action is session-less and runs guard() before anything else', () => {
  for (const name of ACTIONS) {
    const head = ctrl.slice(Math.max(0, ctrl.indexOf(`function ${name}(`) - 120), ctrl.indexOf(`function ${name}(`));
    assert.match(head, /#\[PublicPage\]/, `${name} PublicPage`);
    assert.match(head, /#\[NoCSRFRequired\]/, `${name} NoCSRFRequired`);
    const body = methodBody(ctrl, name);
    const guard = body.indexOf('$this->guard(');
    assert.ok(guard >= 0, `${name} must call guard()`);
    for (const use of ['$this->collector->', '$body[', 'new DataResponse([\n            \'ok\'']) {
      const at = body.indexOf(use);
      if (at >= 0) assert.ok(at > guard, `${name}: ${use} before guard()`);
    }
  }
});

test('guard order: loopback, secret, HMAC, single use, then the email_mode kill switch', () => {
  const g = methodBody(ctrl, 'guard');
  assert.match(notifyCtrl, /class NotifyInternalController extends InternalApiController/);
  assert.match(methodBody(notifyCtrl, 'secretKey'), /return 'notify_secret';/);
  const order = ['InternalHmac::isLoopback(', '$this->secretKey()', 'InternalHmac::configured(', 'InternalHmac::verify(', '$this->firstUse(', "$this->mode() === 'off'", 'json_decode($raw'];
  let last = -1;
  for (const needle of order) {
    const at = g.indexOf(needle);
    assert.ok(at > last, `${needle} out of order`);
    last = at;
  }
  assert.match(g, /STATUS_SERVICE_UNAVAILABLE/);
  // Both the socket peer and the proxy-resolved address must be loopback.
  const peers = methodBody(ctrl, 'peerAddresses');
  assert.match(peers, /getRemoteAddress\(\)/);
  assert.match(peers, /REMOTE_ADDR/);
  // Mode defaults to off.
  assert.match(methodBody(ctrl, 'mode'), /'email_mode', 'off'/);
});

test('parameters come only from the verified raw body, never from IRequest parsing', () => {
  assert.doesNotMatch(ctrl, /getParam\(|getParams\(|->post\b|\$_POST|\$_GET/);
  assert.match(methodBody(ctrl, 'rawBody'), /php:\/\/input/);
  assert.match(methodBody(ctrl, 'guard'), /InternalHmac::verify\(\$secret, [^;]*\$raw, time\(\)\)/);
});

test('secrets and bodies never reach a log line', () => {
  for (const src of [ctrl, collector]) {
    for (const m of src.matchAll(/logger->\w+\(([^;]*)\);/g)) {
      assert.doesNotMatch(m[1], /\$secret|\$raw|\$body|\$sig|\$email|getHeader/, m[0]);
    }
  }
});

test('HMAC compare is constant time and the replay key hides the signature', () => {
  assert.match(methodBody(hmac, 'verify'), /hash_equals\(/);
  assert.doesNotMatch(methodBody(hmac, 'verify'), /[^!=]==[^=]|!=[^=]/);
  assert.match(methodBody(hmac, 'replayKey'), /hash\('sha256'/);
  assert.match(methodBody(ctrl, 'firstUse'), /->add\(InternalHmac::replayKey\(\$signature\), 1, InternalHmac::REPLAY_TTL\)/);
});

test('EmailLevelProvider is exactly the contract shared with WP 1-A', () => {
  assert.equal(provider, `<?php
declare(strict_types=1);
namespace OCA\\ProjectHub\\Service;

interface EmailLevelProvider {
    public const IMMEDIATE = 'immediate';
    public const DIGEST = 'digest';
    public const OFF = 'off';
    /** Effective email level for one user in one project (collective id), after tier floors, clamps and the global switch. */
    public function effective(string $uid, int $collectiveId): string;
    /** True when the user has turned all group email off. */
    public function globalOff(string $uid): bool;
}
`);
});

test('the real preference service is registered behind the interface', () => {
  assert.match(app, /registerServiceAlias\(EmailLevelProvider::class, EmailPreferenceService::class\)/);
  assert.doesNotMatch(app, /TEMP/);
  assert.doesNotMatch(collector, /EmailPreferenceService/);
});

test('collector: independent membership gate, no session impersonation, no app view code (R3)', () => {
  assert.doesNotMatch(collector, /setVolatileActiveUser|->prepare\(|IUserSession|setUserId|loginWithPassword/);
  // Every entry point goes through the user's own collectives list, archived removed.
  const member = methodBody(collector, 'memberProjects');
  assert.match(member, /->listForUser\(\$uid\)/);
  assert.match(member, /archived_projects/);
  for (const name of ['recipients', 'collect', 'preferences']) {
    assert.match(methodBody(collector, name), /\$this->memberProjects\(\$uid\)/, name);
  }
  const collect = methodBody(collector, 'collect');
  assert.ok(collect.indexOf('->isEnabled()') < collect.indexOf('memberProjects('));
  assert.ok(collect.indexOf('->globalOff($uid)') < collect.indexOf('memberProjects('));
  // Gate 4: the level filter runs over every item after the sources.
  assert.match(collect, /isset\(\$ctx\[\$it\['projectId'\]\]\) && DigestPolicy::keep\(/);
  // Board posts only through the reader's own project groups.
  const board = methodBody(collector, 'boardItems');
  assert.match(board, /\$p\['readable'\]/);
  assert.match(collect, /BoardPolicy::readableGroups\(\$groups, \$callerGroups\)/);
  // Talk: never a public room, and only as a current attendee.
  const talk = methodBody(collector, 'talkItems');
  assert.match(talk, /publicRoomTokens\(\)/);
  assert.match(talk, /if \(\$att === null\) \{\s*continue;/);
  // Notifications: above both last_send_id and the caller's cursor.
  assert.match(methodBody(collector, 'notifications'), /max\(\$lastSendId, \$after\)/);
  // Calendar: own dav activity rows only; attendees skipped (iMIP already sent).
  const cal = methodBody(collector, 'calendarItems');
  assert.match(cal, /'affecteduser', \$qb->createNamedParameter\(\$uid\)/);
  assert.match(cal, /DigestPolicy::isAttendee\(/);
});

test('prefs writes only email.global and email.<id>, and only for current members', () => {
  const p = methodBody(collector, 'preferences');
  const writes = [...p.matchAll(/setUserValue\(\$uid, self::APP, ([^,]+),/g)].map((m) => m[1]);
  assert.deepEqual(writes, ["'email.global'", "'email.' . $id"]);
  assert.ok(p.indexOf("'not_member'") < p.indexOf("'email.' . $id"));
});

test('info.xml and package.json versions agree', () => {
  const info = read('appinfo/info.xml').match(/<version>([^<]+)<\/version>/)[1];
  const pkg = JSON.parse(read('package.json')).version;
  assert.equal(info, pkg);
});

function runPhp() {
  let r = spawnSync('php', ['tests/php/digest-harness.php'], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', 'tests/php/digest-harness.php'], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}
const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('HMAC: valid, skew edges, tampering, weak secrets, malformed headers', opts, () => {
  const h = out.hmac;
  assert.equal(h.ok, '');
  assert.equal(h.okUpper, '');
  assert.equal(h.okEdgeSkew, '');
  assert.equal(h.emptyBodyGet, '');
  assert.equal(h.staleSkew, 'stale');
  assert.equal(h.futureSkew, 'stale');
  for (const k of ['tamperedBody', 'otherTimestamp', 'wrongSecret', 'emptySignature', 'truncatedSignature']) assert.equal(h[k], 'bad_signature', k);
  assert.equal(h.shortSecret, 'not_configured');
  assert.equal(h.emptySecret, 'not_configured');
  assert.equal(h.badTimestamp, 'bad_timestamp');
  assert.equal(h.vector, h.vectorExpected);
  assert.equal(h.vector, 'f05f2539e3ae1c49aec5f8cfdad75ef6b06480b133973ffbb7ec9e18827af177');
  assert.equal(h.replayKeyHidesSig, true);
  assert.equal(h.replayTtlOutlivesSkew, true);
  assert.deepEqual(h.loopback, [true, true, true, true, false, false, false, false, false, false, false]);
});

test('keep(): level x kind x personal table', opts, () => {
  const all = ['board_post', 'board_comment', 'chat_mention', 'chat_unread', 'card_assigned', 'card_mention', 'card_comment', 'card_due', 'calendar']
    .flatMap((k) => [k, `${k}+p`]);
  assert.deepEqual(out.keep.digest, all);
  assert.deepEqual(out.keep.immediate, ['chat_unread', 'chat_unread+p', 'card_due', 'card_due+p']);
  assert.deepEqual(out.keep.mentions, ['chat_unread+p', 'card_due+p']);
  assert.deepEqual(out.keep.off, []);
  assert.deepEqual(out.keep.weird, [], 'unknown level fails closed');
  assert.deepEqual(out.contributes, [true, true, true, false, false]);
});

test('eligibility: global off and all-off users get no job', opts, () => {
  assert.deepEqual(out.eligible, {
    oneDigest: true, immediateOnly: true, mentionsOnly: true, allOff: false, none: false, globalOff: false, unknown: false,
  });
});

test('window: 72 h cap, email.since, half-open bounds, refusals', opts, () => {
  const to = 1_800_000_000;
  assert.deepEqual(out.window.normal, { from: to - 86400, to });
  assert.deepEqual(out.window.capped, { from: to - 72 * 3600, to });
  assert.deepEqual(out.window.since, { from: to - 3600, to });
  assert.deepEqual(out.window.sinceAfterTo, { from: to, to });
  assert.equal(out.window.inverted, 'bad_window');
  assert.equal(out.window.equal, 'bad_window');
  assert.equal(out.window.negative, 'bad_window');
  assert.equal(out.window.future, 'future_window');
  assert.deepEqual(out.window.slack, { from: to - 86400, to: to + 300 });
  assert.deepEqual(out.inWindow, [false, true, true, false]);
});

test('notifications: last_send_id and cursor exclusion, allowlist', opts, () => {
  assert.deepEqual(out.fresh, { aboveBoth: true, equalLastSend: false, belowCursor: false, noCursors: true });
  assert.deepEqual(out.notificationKind, [
    'chat_mention', 'chat_mention', null, null, null, 'card_assigned', 'card_mention', null, null, null, null,
  ]);
  assert.deepEqual(out.deckActor, ['bo', null, null, null]);
  assert.deepEqual(out.talkCommentId, [42, null, null, null]);
  assert.deepEqual(out.human, [true, true, true, true, false, false, false, false]);
  assert.deepEqual(out.commentPersonal, { ownPost: true, commentedBefore: true, bystander: false });
});

test('calendar: change subjects, params, iCalendar start and attendees', opts, () => {
  assert.deepEqual(out.calendarChange, ['created', 'updated', 'deleted', 'deleted', null, null, null]);
  assert.deepEqual(out.calendarParams[0], { actor: 'bo', eventUid: 'abc-1', name: 'Meeting', classified: false });
  assert.equal(out.calendarParams[1].classified, true);
  assert.deepEqual(out.calendarParams[2], { actor: null, eventUid: null, name: null, classified: false });
  // 18:00 New York on 3 Dec 2026 is 23:00 UTC.
  assert.equal(out.ics.tz.start, Date.UTC(2026, 11, 3, 23) / 1000);
  assert.equal(out.ics.utc.start, Date.UTC(2026, 11, 3, 23) / 1000);
  assert.deepEqual(out.ics.tz.attendees, ['will@example.org', 'ana@example.org']);
  assert.deepEqual(out.ics.date, { start: Date.UTC(2026, 11, 24) / 1000, allDay: true, attendees: [] });
  assert.equal(out.ics.badTz.start, null);
  assert.deepEqual(out.ics.empty, { start: null, allDay: false, attendees: [] });
  assert.deepEqual(out.isAttendee, [true, true, false, false]);
});

test('snippets: 160 chars, word boundary, multibyte safe, control characters stripped', opts, () => {
  const s = out.snippet;
  assert.equal(s.short, 'Hello world');
  assert.equal(s.control, 'abc');
  assert.ok([...s.long].length <= 160 && s.long.endsWith('word…'));
  assert.equal([...s.multibyte].length, 160);
  assert.ok(s.multibyte.endsWith('é…'));
  assert.equal(s.exact.length, 160);
  assert.equal([...s.noSpace].length, 160);
});

test('settings parsing: digest hour 5-22 default 7, cms-svc always ignored', opts, () => {
  assert.deepEqual(out.digestHour, [7, 7, 5, 22, 7, 7, 7, 8, 7]);
  assert.deepEqual(out.ignoreUids, [['cms-svc'], ['cms-svc', 'bot', 'calendar-feed']]);
});

test('ordering: categories, then lead projects, then name; items by project then kind then newest', opts, () => {
  assert.deepEqual(out.order, [9, 3, 1, 5, 7]);
  assert.deepEqual(out.orderNoLead, [1, 3, 5, 9, 7]);
  assert.deepEqual(out.sortItems, ['board_post:5', 'board_post:4', 'board_post:3', 'board_comment:2', 'card_due:1:1', 'board_post:6']);
});

test('dedupe and hard cap', opts, () => {
  assert.deepEqual(out.dedupe, ['card_mention:10', 'card_comment:12', 'card_comment:13', 'board_post:1']);
  assert.deepEqual(out.cap, { kept: 300, cut: 5, last: 300 });
});

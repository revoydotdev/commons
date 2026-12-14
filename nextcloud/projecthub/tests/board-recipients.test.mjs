// Immediate Message Board email, Nextcloud side (spec project-notifications WP 2-A):
// static checks over the PHP source, plus the pure BoardRecipientPolicy rules run
// under php or the php:8.3-cli-alpine image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const ctrl = read('lib/Controller/NotifyInternalController.php');
const feed = read('lib/Service/BoardEventFeed.php');
const policy = read('lib/Service/BoardRecipientPolicy.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) (?:static )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

function runPhp() {
  const args = ['tests/php/board-recipients-harness.php'];
  let r = spawnSync('php', args, { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', ...args], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('routes: events and collect are POST under /internal/notify', () => {
  assert.match(routes, /'name' => 'notifyInternal#events', 'url' => '\/internal\/notify\/events', 'verb' => 'POST'/);
  assert.match(routes, /'name' => 'notifyInternal#collect', 'url' => '\/internal\/notify\/collect', 'verb' => 'POST'/);
});

test('events and collect are session-less and run the existing guard() first', () => {
  for (const name of ['events', 'collect']) {
    const head = ctrl.slice(Math.max(0, ctrl.indexOf(`function ${name}(`) - 120), ctrl.indexOf(`function ${name}(`));
    assert.match(head, /#\[PublicPage\]/, `${name} PublicPage`);
    assert.match(head, /#\[NoCSRFRequired\]/, `${name} NoCSRFRequired`);
    const body = methodBody(ctrl, name);
    const guard = body.indexOf('$this->guard($body)');
    assert.ok(guard >= 0, `${name} must call guard()`);
    for (const use of ['$this->feed->', '$body[']) {
      assert.ok(body.indexOf(use) > guard, `${name}: ${use} before guard()`);
    }
  }
  // The shared guard, keyed on notify_secret and email_mode for this controller.
  assert.match(ctrl, /extends InternalApiController/);
  assert.match(methodBody(ctrl, 'secretKey'), /'notify_secret'/);
  assert.match(methodBody(ctrl, 'mode'), /'email_mode', 'off'/);
});

test('collect: the portal names only an event key; recipients are computed here', () => {
  const c = methodBody(ctrl, 'collect');
  assert.match(c, /BoardRecipientPolicy::parseEventKey\(\$key\) === null/);
  assert.doesNotMatch(c, /\$body\['(?:uids?|recipients|email)/);
});

test('feed: independent membership gate, no session impersonation, no app view code', () => {
  assert.doesNotMatch(feed, /setVolatileActiveUser|->prepare\(|IUserSession|setUserId|loginWithPassword/);
  const collect = methodBody(feed, 'collect');
  // The decision is the pure policy, fed with facts evaluated now.
  assert.match(collect, /BoardRecipientPolicy::decide\(/);
  assert.match(collect, /BoardRecipientPolicy::isMember\(\$inPostGroup, \$globalAdmin, \$circle, \$private\)/);
  assert.match(collect, /\$this->levels->effective\(\$uid, \$projectId\)/);
  assert.match(collect, /\$this->levels->globalOff\(\$uid\)/);
  assert.match(collect, /\$this->projectForPost\(\$postId\)/);
  assert.match(methodBody(feed, 'projectForPost'), /archived_projects/);
  assert.match(collect, /private_projects/);
  assert.match(collect, /notify_ignore_uids/);
  // Circle membership through the user's own Collectives list.
  assert.match(methodBody(feed, 'circleMember'), /->findForUser\(\$uid, \$projectId\)/);
  // Readers of the post only through its own project groups.
  assert.match(collect, /array_intersect\(\$projectGroups, \$postGroups\)/);
  // Groups attached to every circle never map a post to a project.
  assert.match(methodBody(feed, 'projectsForPosts'), /ResourceResolver::IGNORED_GROUPS/);
  assert.match(methodBody(feed, 'projectsForPosts'), /isNull\('c\.trash_timestamp'\)/);
});

test('feed: cursors advance over non-events and a null cursor starts from now', () => {
  const ev = methodBody(feed, 'events');
  assert.match(ev, /if \(\$postAfter === null\) \{\s*\$postCursor = \$this->maxId\(/);
  assert.match(ev, /if \(\$commentAfter === null\) \{\s*\$commentCursor = \$this->maxId\(/);
  assert.match(ev, /\$commentCursor = \$comments === \[\] \? \$commentAfter : \(int\)\$comments\[count\(\$comments\) - 1\]\['id'\]/);
  // System comments are skipped after the cursor was taken.
  assert.match(ev, /'actor_type'\] !== 'users' \|\| \(string\)\$c\['verb'\] !== 'comment'/);
});

test('policy stays pure', () => {
  assert.doesNotMatch(policy, /\buse OCP\\|\\OC::|Server::get/);
});

test('event keys and request validation', opts, () => {
  assert.deepEqual(out.keys, [['board_post', 12], ['board_comment', 34], null, null, null, null, null, null, 'board_comment:9']);
  assert.deepEqual(out.cursor, [null, 0, 41, false, false, false]);
  assert.deepEqual(out.limit, [200, 1, 500, false, false, false]);
});

test('membership: private projects email only their own members, never via the admin route', opts, () => {
  assert.deepEqual(out.member, [true, true, false, true, false, false]);
  assert.deepEqual(out.personal, [true, true, false, false]);
});

test('recipient decision table', opts, () => {
  assert.deepEqual(out.decide, {
    immediatePost: 'send:level',
    immediateComment: 'send:level',
    digestPost: 'skip:not_immediate',
    author: 'skip:author',
    archived: 'skip:archived',
    notMember: 'skip:not_member',
    notMemberPicked: 'skip:not_member',
    disabled: 'skip:disabled',
    noEmail: 'skip:no_email',
    globalOff: 'skip:global_off',
    globalOffPicked: 'skip:global_off',
    levelOffPicked: 'skip:level_off',
    levelOffEveryone: 'skip:level_off',
    pickedPost: 'send:picked',
    pickedComment: 'skip:not_immediate',
    everyonePost: 'send:everyone',
    everyoneComment: 'skip:not_immediate',
    personalNow: 'send:personal',
    personalHeld: 'skip:not_immediate',
    personalMentions: 'send:personal',
    mentionsNotPersonal: 'skip:not_immediate',
    personalOnPostKind: 'skip:not_immediate',
  });
});

test('primary project skips archived ones', opts, () => {
  assert.deepEqual(out.primary, [4, 9, null, null]);
});

test('author picks: anyone may add members; everyone only for chairs and admins', opts, () => {
  assert.deepEqual(out.everyoneTiers, [true, true, false, false, false]);
  assert.deepEqual(out.picks.ok, { uids: ['bea', 'cyd'], toEveryone: false, error: null });
  assert.equal(out.picks.nonMember.error, 'notify_not_member');
  assert.equal(out.picks.everyoneActive.error, 'notify_everyone_forbidden');
  assert.deepEqual(out.picks.everyoneChair, { uids: [], toEveryone: true, error: null });
  assert.equal(out.picks.tooMany.error, 'notify_too_many');
});

test('reply mode, pilot list and the tier-enforced reply gate', opts, () => {
  assert.deepEqual(out.replyMode, ['off', 'off', 'pilot', 'on', 'off']);
  assert.deepEqual(out.pilotUids, [['admin1', 'admin2'], [], []]);
  assert.deepEqual(out.replyEnabled, [false, true, false, true]);
  assert.deepEqual(out.mayReply, {
    observer: false, active: true, chair: true, superadmin: true, instanceAdmin: true, activeElsewhere: false,
  });
});

test('Specific members only emails just the picks; nobody else by level', opts, () => {
  assert.deepEqual(out.onlyPicked, {
    picked: 'skip:level_off',
    immediateNotPicked: 'skip:not_picked',
    pickedGlobalOff: 'skip:global_off',
    comment: 'send:level',
  })
})

test('new-post audiences: all active members, or just the picks plus the ONLY marker', opts, () => {
  assert.deepEqual(out.audience.active, { rows: ['bea', 'cyd'], error: null })
  assert.deepEqual(out.audience.specific, { rows: ['bea', 'cyd', '!'], error: null })
  assert.deepEqual(out.audience.specificNone, { rows: ['!'], error: null })
  assert.deepEqual(out.audience.specificStranger, { rows: [], error: 'notify_not_member' })
  assert.deepEqual(out.audience.bad, { rows: [], error: 'notify_bad_audience' })
})

test('board drafts are normalised to the post limits; empty means delete', opts, () => {
  assert.equal(out.drafts.key, 'board_draft.16')
  assert.equal(out.drafts.empty, null)
  assert.equal(out.drafts.notArray, null)
  assert.deepEqual(out.drafts.kept, { subject: 'Hi', message: 'm', audience: 'active', picked: ['bea'], ts: 5 })
  assert.deepEqual(out.drafts.specific, { subject: '', message: 'only body', audience: 'specific', picked: [], ts: 9 })
  assert.equal(out.drafts.longSubject, 512)
})

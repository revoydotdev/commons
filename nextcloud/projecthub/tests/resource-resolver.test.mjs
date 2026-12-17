// Static checks over the resource resolver and the membership gates.
// php is not installed locally; behaviour was exercised on prod with php-legacy
// (see the fix-round report). These pin the precedence and the wiring.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const resolver = read('lib/Service/ResourceResolver.php');
const home = read('lib/Controller/HomeController.php');
const data = read('lib/Service/ProjectDataService.php');
const adapter = read('lib/Service/CollectivesAdapter.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) (?:static )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

test('override comes first, then ACL, then title, for every resource', () => {
  for (const [fn, key] of [['deckBoardId', 'deckBoardId'], ['talkRoom', 'talkToken'], ['calendarUri', 'calendarUri']]) {
    const body = methodBody(resolver, fn);
    const ov = body.indexOf(`$ov['${key}']`);
    const acl = body.indexOf('groupsFor(');
    assert.ok(ov >= 0 && acl >= 0 && ov < acl, `${fn}: override must precede the group/ACL lookup`);
  }
  assert.match(resolver, /'resources\.' \. \$collectiveId/);
});

test('ACL sources are Deck board ACL, Talk group attendees and group calendar shares', () => {
  assert.match(methodBody(resolver, 'deckBoardId'), /deck_board_acl[\s\S]*a\.participant/);
  assert.match(methodBody(resolver, 'talkRoom'), /'groups'[\s\S]*a\.actor_id/);
  assert.match(methodBody(resolver, 'calendarUri'), /principals\/groups\//);
});

test('catch-all groups never count as ownership evidence', () => {
  assert.match(resolver, /IGNORED_GROUPS = \[[^\]]*'legacy-superadmin'/);
  // org-admins (attached everywhere, but also the Admin project's own group) is scoped, not ignored.
  assert.match(resolver, /return \$this->groupCache\[\$collectiveId\] = GlobalAdmins::projectScope\(\$groups\);/);
  // A post to org-admins belongs only to the Admin project, not to every circle that carries it.
  const feed = fs.readFileSync(new URL('../lib/Service/BoardEventFeed.php', import.meta.url), 'utf8');
  assert.match(feed, /\$collectivesByGid\[GlobalAdmins::group\(\)\] = array_values\(array_filter\(/);
});

test('title fallback only accepts real matches (requireMatch)', () => {
  assert.match(methodBody(resolver, 'deckBoardId'), /'id', true\)/);
  assert.match(methodBody(resolver, 'talkRoom'), /'id', true\)/);
  assert.match(methodBody(resolver, 'pick'), /\$requireMatch && \$score === 0/);
});

test('exact title outranks a normalized match so US-South Hub / US - South Hub stay apart', () => {
  const body = methodBody(resolver, 'pick');
  assert.match(body, /\$score = 2;/);
  assert.match(body, /\$score = 1;/);
});

test('links() and ProjectDataService both use the resolver, not name lookups', () => {
  assert.match(methodBody(home, 'links'), /resolver->resolve\(/);
  assert.match(data, /resolver->deckBoardId\(/);
  assert.match(data, /resolver->talkRoom\(/);
  assert.match(data, /resolver->calendarUri\(/);
  assert.doesNotMatch(data, /function findDeckBoard|function findTalkRoom/);
  assert.doesNotMatch(home, /function findDeckBoard|function findTalkToken/);
});

test('markVisit and setPin require membership before writing', () => {
  for (const name of ['markVisit', 'setPin']) {
    const body = methodBody(home, name);
    const gate = body.indexOf('->requireMember(');
    const write = body.indexOf('setUserValue(');
    assert.ok(gate >= 0, `${name} must call requireMember`);
    assert.ok(gate < write, `${name}: requireMember must precede setUserValue`);
    assert.match(body, /catch \(NotMemberException\) \{\s*return new DataResponse\(\[\], Http::STATUS_NOT_FOUND\);/);
  }
});

test('docs returns real pages through the adapter; files and chat have the agreed shape', () => {
  assert.match(methodBody(data, 'docs'), /collectives->recentPages\(/);
  assert.match(adapter, /getPageLink\(/);
  assert.match(adapter, /'emoji' => /);
  const files = methodBody(data, 'files');
  for (const k of ["'name'", "'url'", "'ts'", "'mime'"]) assert.ok(files.includes(k), `files.recent.${k}`);
  assert.match(files, /\.attachments/);
  assert.match(files, /httpd\/unix-directory/);
  const chat = methodBody(data, 'chat');
  for (const k of ["'unread'", "'lastAt'", "'lastActor'", "'lastSnippet'"]) assert.ok(chat.includes(k), `chat.${k}`);
  assert.match(chat, /verb', \$qb->createNamedParameter\('comment'/);
  assert.match(chat, /mb_substr\(\$text, 0, 119\)/);
});

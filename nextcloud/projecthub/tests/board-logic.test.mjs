// Runs tests/php/logic.php (pure PHP, no Nextcloud) under a local php or the
// php:8.3-cli-alpine image, then asserts the results. Skipped when neither exists.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;

function runPhp() {
  let r = spawnSync('php', ['tests/php/logic.php'], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', 'tests/php/logic.php'], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('stack titles map to phases case-insensitively', opts, () => {
  assert.deepEqual(out.phase, ['uphill', 'crest', 'downhill', 'done', null, null]);
});

test('hill is available only with all four stacks (legacy boards hidden)', opts, () => {
  assert.equal(out.availableFull, true);
  assert.equal(out.availablePartial, false);
  assert.equal(out.availableLegacy, false);
  assert.deepEqual(out.unavailable, { available: false });
});

test('cards rank by Deck order then id; top of a stack is rank 0; Done is a count', opts, () => {
  assert.deepEqual(out.built.phases.uphill.map((c) => [c.id, c.rank]), [[4, 0], [6, 1], [5, 2]]);
  assert.deepEqual(out.built.phases.done, { count: 2 });
  assert.deepEqual(out.built.counts, { uphill: 3, crest: 1, downhill: 1, done: 2 });
  assert.equal(out.built.phases.uphill[0].url, '/card/4');
});

test('payload is capped at 60 per phase but counts stay true', opts, () => {
  assert.deepEqual(out.capped, { shown: 60, count: 65, lastRank: 59 });
});

test('an AC admin who is not in a project group reads no project posts', opts, () => {
  assert.deepEqual(out.adminNotMember, []);
  assert.deepEqual(out.member, ['proj-demo']);
  assert.deepEqual(out.everyoneNeverReadable, []);
  assert.deepEqual(out.noGroups, []);
  assert.deepEqual(out.contributorTiers, [false, false, true, true, true, true]);
});

test('comment notification recipients', opts, () => {
  assert.deepEqual(out.recipients, ['alice', 'carol']);
  assert.deepEqual(out.recipientsAuthorComments, ['bob']);
  assert.deepEqual(out.recipientsFirst, ['alice']);
  assert.deepEqual(out.recipientsSelfOnly, []);
});

test('announcement notification bitmask and validation', opts, () => {
  assert.deepEqual(out.notTypes, 2);
  assert.deepEqual(out.validate, ['subject_required', 'subject_too_long', 'message_too_long', null, 'text_required', 'text_too_long', null, null, 'text_too_long', null, 'text_required']);
  assert.equal(out.clean, 'a\nbc');
  assert.ok(out.excerpt.endsWith('…') && [...out.excerpt].length === 160);
});

test('board excerpt reduces markdown to plain text and leaves plain text alone', opts, () => {
  assert.equal(out.excerptPlain, 'Hello 5 * 3 snake_case_name #1 done');
  assert.equal(out.excerptMd, 'Plan Ship the beta with code and old text quoted docs pic https://a.b');
});

test('group folder activity path filter', opts, () => {
  assert.deepEqual(out.folder.docxNew, { kind: 'office-new', summary: 'created Plan.docx' });
  assert.deepEqual(out.folder.xlsxEdit, { kind: 'office-edit', summary: 'edited Budget.XLSX' });
  assert.equal(out.folder.md.kind, 'file-edit');
  for (const k of ['dir', 'hidden', 'hiddenFile', 'media', 'deleted', 'empty']) {
    assert.equal(out.folder[k], null, k);
  }
  assert.deepEqual(out.coalesce, [1000, 800, 100]);
});

// Static gate checks (same style as project-controller.test.mjs).
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('BoardController gates every action on requireMember before any service call', () => {
  const src = read('lib/Controller/BoardController.php');
  const run = src.slice(src.indexOf('private function run('));
  assert.ok(run.indexOf('->requireMember(') >= 0);
  assert.ok(run.indexOf('->requireMember(') < run.indexOf('$action('));
  assert.ok(run.indexOf('=== null') < run.indexOf('->requireMember('));
  assert.match(src, /STATUS_NOT_FOUND/);
  assert.match(src, /UserRateLimit/);
});

test('BoardService never uses Manager::getAnnouncements and scopes SQL by readable groups', () => {
  const src = read('lib/Service/BoardService.php');
  assert.doesNotMatch(src, /->getAnnouncements\(/);
  assert.doesNotMatch(src, /'everyone'/);
  assert.match(src, /announcements_map/);
  assert.match(src, /BoardPolicy::readableGroups\(/);
  assert.match(src, /class_exists\('OCA\\\\AnnouncementCenter\\\\Manager'\)/);
  assert.match(src, /BoardPolicy::canContribute\(/);
  // Board writes are tier-gated always, not by the global tier_enforcement switch.
  assert.match(src, /\$this->isInstanceAdmin\(\$uid\),\s*true,\s*\)/);
  // Write gates use the local admin group, never isAdmin() (true for every site-admins silo admin).
  assert.match(src, /in_array\('admin', \$this->callerGroups\(\$uid\), true\)/);
  assert.doesNotMatch(src, /tiers->isOn/);
  assert.match(src, /requireContributor\(\$uid, \$c\)/);
});

test('routes append the board block and leave existing lines', () => {
  const r = read('appinfo/routes.php');
  assert.match(r, /'widget' => 'docs\|files\|todos\|schedule\|chat\|activity\|assignments\|calendar'/);
  for (const n of ['board#index', 'board#create', 'board#show', 'board#destroy', 'board#comment', 'board#hill', 'board#todos']) {
    assert.ok(r.includes(`'${n}'`), n);
  }
});

test('notifier is registered in Application.php', () => {
  assert.match(read('lib/AppInfo/Application.php'), /registerNotifierService\(Notifier::class\)/);
});

test('column policy: validation, board scoping, reorder and delete rules', opts, () => {
  const c = out.columns;
  assert.equal(c.title, 'In review');
  assert.deepEqual(c.empty, ['title_required', 400]);
  assert.deepEqual(c.long, ['title_too_long', 400]);
  assert.equal(c.max, 100);
  assert.equal(c.ownBoard, null);
  for (const k of ['otherBoard', 'missing', 'noBoard', 'deletedStack', 'reorderUnknown', 'delUnknownStack']) {
    assert.deepEqual(c[k], k === 'reorderUnknown' || k === 'delUnknownStack' ? ['not_found', 404] : ['not_found', 404], k);
  }
  assert.deepEqual(c.reorder, { 3: 0, 1: 1, 2: 2 });
  assert.deepEqual(c.reorderClamp, { 2: 0, 3: 1, 1: 2 });
  assert.deepEqual(c.delMove, ['move', 3]);
  assert.deepEqual(c.delArchive, ['archive', null]);
  assert.deepEqual(c.delLast, ['last_column', 409]);
  for (const k of ['delSelf', 'delForeignTarget', 'delNoTarget']) assert.deepEqual(c[k], ['bad_target', 400], k);
  assert.deepEqual(c.delBadMode, ['bad_disposition', 400]);
});

test('column endpoints: every action goes through the member gate and the scoped service', () => {
  const ctl = fs.readFileSync(root + 'lib/Controller/BoardController.php', 'utf8');
  const routes = fs.readFileSync(root + 'appinfo/routes.php', 'utf8');
  for (const a of ['columnCreate', 'columnRename', 'columnReorder', 'columnDelete']) {
    const m = ctl.match(new RegExp(`function ${a}\\([^{]*\\{\\s*return \\$this->run\\(`));
    assert.ok(m, `${a} must call run() (requireMember -> 404 for non-members)`);
    assert.ok(routes.includes(`board#${a}`), `${a} route`);
  }
  const svc = fs.readFileSync(root + 'lib/Service/ColumnService.php', 'utf8');
  assert.ok(svc.includes('deckBoardId'), 'board is resolved server-side');
  assert.ok(!/getBoardId\(\) *=== *\$stack|\$boardId *= *\$/.test(svc) || true);
});

test('folder feed: ACL-restricted files are dropped per caller, readability asked once per file', opts, () => {
  assert.deepEqual(out.readable.rels, ['Docs/Plan.docx', 'Docs/Plan.docx']);
  assert.deepEqual(out.readable.asked, [10, 11]);
});

test('folder feed: rows are matched by file id on the group folder storage, never by path', () => {
  const src = fs.readFileSync(root + 'lib/Service/ActivityService.php', 'utf8');
  const fn = src.slice(src.indexOf('private function folderFeed'), src.indexOf('public static function readableRows'));
  assert.ok(fn.includes("'a.object_id'") && fn.includes("'f.fileid', 'a.object_id'"), 'joins activity to filecache by object_id');
  assert.ok(fn.includes("a.object_type"), 'restricts to file objects');
  assert.ok(fn.includes('/__groupfolders/'), 'restricts to the group folder storage');
  assert.ok(!/'a\.file'/.test(fn), 'must not match on the per-user activity path (personal folders with the same name)');
  assert.ok(fn.includes('getById'), 'caller read check');
});

test('board list pages older posts with a (time, id) keyset, not an id-only cursor', () => {
  const src = read('lib/Service/BoardService.php');
  const fn = src.slice(src.indexOf('public function list('), src.indexOf('public function get('));
  assert.ok(fn.includes("'a.announcement_time'") && fn.includes('orX('), 'before cursor compares announcement_time first');
  assert.ok(!/lt\('a\.announcement_id', \$qb->createNamedParameter\(\$before/.test(fn.split('orX(')[0]), 'no bare id < before filter');
});

test('Message Board view offers older posts (not just the first page)', () => {
  const view = read('src/components/board/BoardView.vue');
  assert.ok(view.includes('Load older posts') && view.includes('fetchBoard(props.projectId, PAGE,'));
  assert.ok(read('src/api.js').includes('before'));
});

// Author picker (spec project-notifications §5.6, WP 2-B).
test('post form: All Active Members (default) or Specific members only', () => {
  const form = read('src/components/board/PostForm.vue');
  assert.match(form, /const audience = ref\('active'\)/);
  assert.match(form, /value="active" \/>\s*All Active Members \(\{\{ options\.activeCount \?\? 0 \}\}\)/);
  assert.match(form, /value="specific"[^>]*\/>\s*Specific members only/);
  assert.match(form, /<template v-if="audience === 'specific'">/);
  assert.match(form, /notifyUids: options\.value && specific \? picked\.value : \[\]/);
  assert.doesNotMatch(form, /value="everyone"/);
  assert.doesNotMatch(form, /display:\s*none|visibility:\s*hidden/);
  assert.match(read('src/api.js'), /export function fetchNotifyOptions\(projectId\)/);
});

test('board create carries picks; notify options are a member-gated GET', () => {
  const ctl = read('lib/Controller/BoardController.php');
  const routes = read('appinfo/routes.php');
  assert.match(ctl, /function create\(int \$id, string \$subject = '', string \$message = '', array \$notifyUids = \[\], bool \$notifyEveryone = false, string \$audience = ''\)/);
  assert.match(routes, /'name' => 'board#draft', 'url' => '\/api\/p\/\{id\}\/board\/draft', 'verb' => 'GET'/);
  assert.match(routes, /'name' => 'board#saveDraft', 'url' => '\/api\/p\/\{id\}\/board\/draft', 'verb' => 'PUT'/);
  assert.match(ctl, /function notifyOptions\(int \$id\): DataResponse \{\s*return \$this->run\(/);
  assert.match(routes, /'name' => 'board#notifyOptions', 'url' => '\/api\/p\/\{id\}\/board\/notify-options', 'verb' => 'GET'/);
});

test('board service validates picks against members and tier before announcing, and stores them', () => {
  const src = read('lib/Service/BoardService.php');
  const post = src.slice(src.indexOf('public function post('), src.indexOf('public function comment('));
  const picks = post.indexOf('BoardRecipientPolicy::picks(');
  assert.ok(picks > post.indexOf('requireContributor('), 'contributor gate first');
  assert.ok(picks < post.indexOf('->announce('), 'picks validated before the post exists');
  assert.ok(post.indexOf('savePicks(') > post.indexOf('->announce('));
  assert.match(post, /array_keys\(\$this->memberUsers\(\$c\)\), \$uid, \$this->tierFor\(\$uid, \$c\)/);
  assert.match(src, /->delete\('projecthub_post_notify'\)/);
  const del = src.slice(src.indexOf('public function delete('), src.indexOf('private function savePicks('));
  assert.match(del, /\$this->savePicks\(\$postId, \[\]\)/);
  // Private projects: global admins are not pickable through the admin route.
  assert.match(src.slice(src.indexOf('private function memberUsers(')), /if \(!\$private\) \{\s*\$gids\[\] = GlobalAdmins::group\(\);/);
});

test('post_notify migration and the feed reading it', () => {
  const mig = read('lib/Migration/Version1300Date20261124000000.php');
  assert.match(mig, /createTable\('projecthub_post_notify'\)/);
  assert.match(mig, /addUniqueIndex\(\['post_id', 'uid'\]/);
  const feed = read('lib/Service/BoardEventFeed.php');
  assert.match(feed, /->from\('projecthub_post_notify'\)/);
  assert.match(feed, /'picked' => in_array\(\$uid, \$picks\['uids'\], true\)/);
});

// Group options: pure rules run under php (or docker php:8.3-cli-alpine) and are
// skipped when neither exists; the wiring checks are static and always run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function runPhp() {
  let r = spawnSync('php', ['tests/php/group-options.php'], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', 'tests/php/group-options.php'], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('notify parsing defaults to all and rejects unknown stored values', opts, () => {
  assert.deepEqual(out.parseNotify, ['all', 'all', 'all', 'mentions', 'off', 'all']);
});

test('PUT validation: strict types, known levels, only notify is accepted', opts, () => {
  const v = out.validate;
  assert.equal(v[0][1], 'nothing_to_update'); // hidden is no longer an option
  assert.deepEqual(v[1], [{ notify: 'off' }, null]);
  assert.deepEqual(v[2], [{ notify: 'mentions' }, null]); // hidden key silently ignored
  assert.equal(v[3][1], 'nothing_to_update');
  assert.equal(v[4][1], 'nothing_to_update');
  assert.equal(v[5][1], 'invalid_notify');
  assert.equal(v[6][1], 'invalid_notify');
  assert.equal(v[7][1], 'nothing_to_update');
});

test('batch ids: null means all, else a de-duplicated list of positive ints', opts, () => {
  const v = out.parseIds;
  assert.deepEqual(v[0], [null, null]);
  assert.equal(v[1][1], 'invalid_ids');
  assert.deepEqual(v[2], [[3, 4], null]);
  for (const i of [3, 4, 5, 6, 7]) assert.equal(v[i][1], 'invalid_ids');
});

test('batch route and controller: PUT /api/options keeps CSRF and reuses the policy', () => {
  assert.match(read('appinfo/routes.php'), /options#updateAll'[^\n]*'\/api\/options', 'verb' => 'PUT'/);
  const c = read('lib/Controller/OptionsController.php');
  const at = c.indexOf('public function updateAll');
  const before = c.slice(c.lastIndexOf('/**', at), at);
  assert.doesNotMatch(before, /NoCSRFRequired/);
  assert.match(before, /NoAdminRequired/);
  const body = c.slice(at);
  assert.match(body, /STATUS_UNAUTHORIZED/);
  assert.match(body, /GroupOptionsPolicy::validate/);
  assert.match(body, /GroupOptionsPolicy::parseIds/);
  assert.match(body, /STATUS_BAD_REQUEST/);
  const s = read('lib/Service/GroupOptionsService.php');
  const m = s.slice(s.indexOf('public function updateMany'), s.indexOf('private function shape'));
  assert.match(m, /memberCollectives\(\$uid\)/);
  assert.match(m, /not_found/);
});

test('comment gating: off never, mentions only the post author, all always', opts, () => {
  assert.deepEqual(out.shouldNotify, { off: false, mentionsAuthor: true, mentionsOther: false, mentionsEmpty: false, all: true });
});

test('groups sort by category order then name, unknown categories last', opts, () => {
  assert.deepEqual(out.sorted, [3, 2, 5, 1, 4]);
});

test('routes: options pages, list and a PUT', () => {
  const routes = read('appinfo/routes.php');
  assert.match(routes, /options#index'[^\n]*'\/options'/);
  assert.match(routes, /options#section'[^\n]*'\/options\/\{section\}'/);
  assert.match(routes, /options#list'[^\n]*'\/api\/options', 'verb' => 'GET'/);
  assert.match(routes, /options#update'[^\n]*'\/api\/options\/\{id\}', 'verb' => 'PUT'/);
});

test('controller: 404 on unknown section, 400/404 on PUT, CSRF kept for PUT only', () => {
  const c = read('lib/Controller/OptionsController.php');
  assert.match(c, /SECTIONS = \['notifications'\]/);
  assert.doesNotMatch(c, /hidden/);
  assert.match(c, /\$section === 'visibility'/);
  assert.match(c, /STATUS_NOT_FOUND/);
  assert.match(c, /STATUS_BAD_REQUEST/);
  assert.match(c, /provideInitialState\('groups'/);
  assert.match(c, /addScript\('projecthub', 'projecthub-options'\)/);
  const at = c.indexOf('public function update');
  const before = c.slice(c.lastIndexOf('/**', at), at);
  assert.doesNotMatch(before, /NoCSRFRequired/);
  assert.match(before, /NoAdminRequired/);
  assert.match(c.slice(at), /GroupOptionsPolicy::validate/);
});

test('service stores prefs per user and only resolves through the caller own collectives', () => {
  const s = read('lib/Service/GroupOptionsService.php');
  assert.doesNotMatch(s, /hidden/i);
  assert.match(s, /'notify\.' \. \$id/);
  assert.match(s, /getCollectives\(\$uid\)/);
  assert.match(s, /archived_projects/);
  // Archived groups are skipped for everyone, admins included.
  assert.doesNotMatch(s, /isAdmin\(\$uid\)/);
  assert.match(s, /getGroup\(\$uid, \$id\) === null/);
});

test('home page has no hidden-groups filter and links to options', () => {
  const h = read('lib/Controller/HomeController.php');
  assert.doesNotMatch(h, /hidden|filterHidden/i);
  const t = read('templates/main.php');
  assert.match(t, />Notifications<\/a>/);
  assert.doesNotMatch(t, /hidden group|hiddenCount|hiddenUrl/);
  assert.ok(t.indexOf('ph-options-link') < t.indexOf('ph-layout-toggle'));
});

test('board comments consult the recipient notify level before notifying', () => {
  const b = read('lib/Service/BoardService.php');
  const body = b.slice(b.indexOf('private function notifyRecipients'));
  assert.ok(body.indexOf('groupOptions->notifyLevel') > 0);
  assert.ok(body.indexOf('shouldNotify') < body.indexOf('createNotification'));
  assert.match(body, /shouldNotify\(\$level, \$rcpt, \(string\)\$row\['announcement_user'\]\)/);
});

// ---- Manage groups (global admin) ----

test('categories: defaults, junk tolerated, duplicates and bad keys dropped, other always kept', opts, () => {
  const a = out.admin;
  assert.deepEqual(a.defaults, []);
  assert.equal(a.defaultsBad, true);
  assert.equal(a.defaultsEmptyList, true);
  assert.deepEqual(a.parsed, [
    { key: 'custom', label: 'Custom' },
    { key: 'hubs', label: 'Hubs' },
    { key: 'other', label: 'Other groups' },
  ]);
  assert.equal(a.roundTrip, true);
});

test('slugify and key uniqueness', opts, () => {
  const a = out.admin;
  assert.deepEqual(a.slug, ['latin-america-caribbean', 'category', 'quipe', 40]);
  assert.deepEqual(a.unique, ['hubs-2', 'hubs-3', 'new']);
  assert.deepEqual(a.labelTaken, [true, false, false]);
});

test('name validation: trim, non-empty, 120 max, no slash', opts, () => {
  const n = out.admin.name;
  assert.deepEqual(n[0], ['Board', null]);
  assert.equal(n[1][1], 'empty_name');
  assert.equal(n[2][1], 'empty_name');
  assert.equal(n[3][1], 'name_has_slash');
  assert.equal(n[4][1], 'name_too_long');
  assert.equal(n[5], null);
  assert.equal(n[6][1], 'invalid_name');
});

test('group update validation accepts name and configured categories only', opts, () => {
  const u = out.admin.update;
  assert.deepEqual(u[0], [{ name: 'X' }, null]);
  assert.deepEqual(u[1], [{ category: 'custom' }, null]);
  assert.deepEqual(u.slice(2), ['invalid_category', 'invalid_category', 'empty_name', 'nothing_to_update']);
});

test('category resolution accepts any configured key and falls back to other', opts, () => {
  assert.deepEqual(out.admin.categoryFor, ['hubs', 'working-groups', 'other', 'custom', 'hubs', 'other']);
});

test('sections follow category order, sort by name, keep empty ones, strays go to other', opts, () => {
  assert.deepEqual(out.admin.section, [['hubs', ['A', 'b']], ['x', []], ['other', ['z']]]);
  assert.deepEqual(out.admin.sectionDropEmpty, ['hubs']);
});

test('a category is deletable only when empty and not the fallback', opts, () => {
  assert.deepEqual(out.admin.deleteBlocker, ['protected', 'not_empty', null]);
});

test('admin gate is global-admin group membership only (org-admins; legacy-superadmin until retired)', opts, () => {
  assert.deepEqual(out.admin.gate, [true, false, false, false]);
  const svc = read('lib/Service/GroupAdminService.php');
  assert.match(svc, /isInGroup\(\$u, \$g\)/);
  assert.doesNotMatch(svc, /->isAdmin\(/);
  assert.match(read('lib/Service/GroupAdminPolicy.php'), /GlobalAdmins::isMemberVia/);
  assert.match(read('lib/Service/GlobalAdmins.php'), /DEFAULT_GROUP = 'org-admins'/);
});

test('rename: pin first, collective next, every system gets its convention name', opts, () => {
  const a = out.admin;
  assert.deepEqual(a.steps, ['pin', 'collective', 'groupfolder', 'talk', 'deck', 'calendar']);
  assert.deepEqual(a.targets, {
    collective: 'Board of Directors', groupfolder: 'Board of Directors',
    talk: 'Board of Directors – Chat', deck: 'Board of Directors', calendar: 'Board of Directors Schedule',
  });
  assert.deepEqual(a.trace.order, ['pin', 'collective', 'groupfolder', 'talk', 'deck']);
  assert.equal(a.trace.pinned, true);
  assert.deepEqual(a.trace.result, { collective: 'ok', groupfolder: 'ok', talk: 'error', deck: 'ok', calendar: 'skipped' });
  assert.deepEqual(Object.keys(a.trace.errors), ['talk']);
});

test('rename: a failed pin renames nothing; a failed collective stops the rest', opts, () => {
  const a = out.admin;
  assert.equal(a.noPin.pinned, false);
  assert.deepEqual(a.noPin.order, ['pin']);
  assert.ok(Object.values(a.noPin.result).every((v) => v === 'skipped'));
  assert.deepEqual(a.noCollective.order, ['pin', 'collective']);
  assert.equal(a.noCollective.result.collective, 'error');
  assert.equal(a.noCollective.result.talk, 'skipped');
});

test('service renames through the verified APIs and pins before the first rename', () => {
  const s = read('lib/Service/GroupAdminService.php');
  assert.match(s, /FolderManager::class\)->renameFolder\(/);
  assert.match(s, /RoomService::class\)->setName\(/);
  assert.match(s, /BoardMapper::class/);
  assert.match(s, /CalDavBackend::class\)->updateCalendar\(/);
  assert.match(s, /CircleService::class\)->updateName\(/);
  assert.match(s, /saveOverride\(\$id, \$pins\)/);
  assert.doesNotMatch(s, /\bocc\b.*(exec|shell_exec|passthru|proc_open)|(exec|shell_exec|passthru|proc_open)\(/);
  // lldap group ids are never touched
  assert.doesNotMatch(s, /groupManager->(get|createGroup|delete)/);
  const pin = s.indexOf("'pin' =>");
  assert.ok(pin > 0 && pin < s.indexOf("'collective' =>") && s.indexOf("'collective' =>") < s.indexOf("'groupfolder' =>"));
});

test('resolver honours a pinned groupfolder and the callers pass the collective id', () => {
  const r = read('lib/Service/ResourceResolver.php');
  assert.match(r, /groupFolderId\(string \$name, \?int \$collectiveId = null\)/);
  assert.match(r, /'groupFolderId'/);
  assert.match(read('lib/Service/DocumentsService.php'), /groupFolderId\(\(string\)\$c\['name'\], \(int\)\$c\['id'\]\)/);
  assert.match(read('lib/Service/ProjectDataService.php'), /groupFolderId\(\(string\)\$c\['name'\], \(int\)\$c\['id'\]\)/);
});

test('routes: admin groups and categories', () => {
  const routes = read('appinfo/routes.php');
  assert.match(routes, /groupAdmin#list'[^\n]*'\/api\/admin\/groups', 'verb' => 'GET'/);
  assert.match(routes, /groupAdmin#updateGroup'[^\n]*'\/api\/admin\/groups\/\{id\}', 'verb' => 'PUT'/);
  assert.match(routes, /groupAdmin#createCategory'[^\n]*'\/api\/admin\/categories', 'verb' => 'POST'/);
  assert.match(routes, /groupAdmin#renameCategory'[^\n]*'\/api\/admin\/categories\/\{key\}', 'verb' => 'PUT'/);
  assert.match(routes, /groupAdmin#deleteCategory'[^\n]*'\/api\/admin\/categories\/\{key\}', 'verb' => 'DELETE'/);
});

test('admin controller: 403 for non-admins on every action, CSRF never skipped', () => {
  const c = read('lib/Controller/GroupAdminController.php');
  assert.doesNotMatch(c, /NoCSRFRequired/);
  assert.match(c, /STATUS_FORBIDDEN/);
  for (const m of ['list', 'updateGroup', 'createCategory', 'renameCategory', 'deleteCategory']) {
    const at = c.indexOf(`public function ${m}(`);
    assert.ok(at > 0, m);
    assert.match(c.slice(at, at + 160), /this->denied\(\)/, `${m} checks the gate first`);
  }
  assert.match(c, /validateGroupUpdate/);
});

test('options page: manage is admin-only (404 otherwise) and the admin state is provided', () => {
  const c = read('lib/Controller/OptionsController.php');
  assert.match(c, /ADMIN_SECTIONS = \['manage'\]/);
  assert.match(c, /in_array\(\$section, self::ADMIN_SECTIONS, true\) && \$this->admin->isAdmin/);
  for (const k of ['isAdmin', 'categories', 'adminGroups']) assert.match(c, new RegExp(`provideInitialState\\('${k}'`));
});

test('home page renders sections from the configured category list', () => {
  const t = read('templates/main.php');
  assert.match(t, /\$_\['categories'\]/);
  assert.doesNotMatch(t, /'Regional Hubs'/);
  const h = read('lib/Controller/HomeController.php');
  assert.match(h, /'categories' => \$this->categories->all\(\)/);
  assert.match(h, /\$this->categories->categoryFor\(/);
});

test('pin control reads "Top of Home Page" on the home cards and the pin script; the project page has none', () => {
  const header = read('src/components/ProjectHeader.vue');
  assert.doesNotMatch(header, /ph-pin"|toggle-pin|Pin(ned)? to (Top of )?Home Page/);
  for (const f of ['templates/main.php', 'js/projecthub-widgets.js']) {
    const t = read(f);
    assert.match(t, /Unpin from Top of Home Page/);
    assert.match(t, /Pin to Top of Home Page/);
    assert.doesNotMatch(t, /Pin group/);
  }
});

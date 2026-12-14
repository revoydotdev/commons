// Static checks over the member-management backend (php is not installed here).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const ctrl = read('lib/Controller/MembersController.php');
const svc = read('lib/Service/MembersService.php');
const project = read('lib/Controller/ProjectController.php');

test('routes declare candidates (GET) and add (POST) under /api/p/{id}/members', () => {
  assert.match(routes, /'name' => 'members#candidates', 'url' => '\/api\/p\/\{id\}\/members\/candidates', 'verb' => 'GET'/);
  assert.match(routes, /'name' => 'members#add', 'url' => '\/api\/p\/\{id\}\/members', 'verb' => 'POST'/);
});

test('both actions gate on Nextcloud admin before any data access, and 403 otherwise', () => {
  assert.match(ctrl, /isAdmin\(\$uid\)/);
  assert.match(ctrl, /STATUS_FORBIDDEN/);
  const gate = ctrl.slice(ctrl.indexOf('function gate('));
  assert.ok(gate.indexOf('isAdmin') < gate.indexOf('requireMember'), 'admin check precedes membership lookup');
  for (const name of ['candidates', 'add']) {
    const body = ctrl.slice(ctrl.indexOf(`function ${name}(`));
    assert.ok(body.slice(0, 400).includes('$this->gate($id, true)'), `${name} calls gate first`);
  }
});

test('chairs may use candidates and add (gate allowChair) but not roster/remove', () => {
  assert.match(ctrl, /function gate\(int \$id, bool \$allowChair = false\)/);
  assert.match(ctrl, /isEffectiveChair\(\$uid, \$group\)/);
  assert.match(ctrl, /\$this->members->isAdmin\(\$this->userId\) \? 'admin' : 'chair'/);
  assert.match(svc, /public function isEffectiveChair\(string \$uid, \?string \$projGroup\): bool/);
  assert.match(svc, /public function add\(string \$actor, string \$group, array \$uids, string \$actorRole = 'admin'\)/);
  assert.match(svc, /'actorRole' => \$actorRole/);
  const remove = svc.slice(svc.indexOf('public function remove('), svc.indexOf('private function callPortal('));
  assert.match(remove, /callPortal\(\$actor, \$group, \$plan\['allowed'\], 'DELETE'\)/); // role defaults to admin
});

test('admins are Nextcloud admins or global admins; the global groups are managed only as the Admin project; portal secret header', () => {
  assert.match(svc, /groups->isAdmin\(\$uid\)\s*\|\| GlobalAdmins::isMemberVia\(\$uid/);
  assert.match(svc, /return GlobalAdmins::pickProjectGroup\(\$groupIds\);/);
  assert.match(svc, /X-ProjectHub-Secret/);
  assert.match(svc, /getValueString\('projecthub', 'portal_members_secret'/);
  assert.match(svc, /\/api\/internal\/projecthub\/members/);
});

test('the secret is never logged', () => {
  for (const line of svc.split('\n').filter((l) => l.includes('logger->'))) {
    assert.ok(!/secret/i.test(line), `log line mentions secret: ${line}`);
  }
});

test('initial state exposes canManageMembers from the admin check', () => {
  assert.match(project, /'canManageMembers' => \$isAdmin && \$group !== null/);
  assert.match(project, /\$isAdmin = \$this->membersService->isAdmin\(\$uid\)/);
});

test('routes declare roster (GET) and remove (DELETE) on /api/p/{id}/members', () => {
  assert.match(routes, /'name' => 'members#roster', 'url' => '\/api\/p\/\{id\}\/members', 'verb' => 'GET'/);
  assert.match(routes, /'name' => 'members#remove', 'url' => '\/api\/p\/\{id\}\/members', 'verb' => 'DELETE'/);
});

test('roster and remove gate on admin first', () => {
  for (const name of ['roster', 'remove']) {
    const body = ctrl.slice(ctrl.indexOf(`function ${name}(`));
    assert.ok(body.slice(0, 400).includes('$this->gate($id)'), `${name} calls gate first`);
  }
});

test('remove calls the portal with DELETE and the same secret header, syncs after a removal', () => {
  assert.match(svc, /public function remove\(/);
  assert.match(svc, /\$method === 'DELETE' \? \$client->delete\(\$url, \$options\)/);
  const remove = ctrl.slice(ctrl.indexOf('function remove('));
  assert.match(remove, /'removed'\] \?\? false\) === true/);
  assert.match(remove, /syncNow\(\$gate\)/);
});

test('syncNow refreshes only the given group before falling back to the full LDAP sync', () => {
  const body = svc.slice(svc.indexOf('public function syncNow('));
  assert.match(body, /UpdateGroupsService/);
  assert.match(body, /handleKnownGroups\(\[\$group\]\)/);
  assert.ok(body.indexOf('handleKnownGroups') < body.indexOf('Jobs\\\\UpdateGroups'));
});

test('remove enforces the self and last-member guards before calling the portal', () => {
  const body = svc.slice(svc.indexOf('public function remove('));
  assert.ok(body.indexOf('planRemoval') < body.indexOf('callPortal'));
  assert.match(body, /emptiesGroup/);
  assert.match(body, /409/);
  assert.match(svc, /strcasecmp\(\$uid, \$actor\) === 0/);
});

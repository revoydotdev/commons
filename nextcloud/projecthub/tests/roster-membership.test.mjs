import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (path) => fs.readFileSync(root + path, 'utf8');

test('the ProjectHub roster includes LDAP project-group users before Circle sync', () => {
  const adapter = read('lib/Service/CollectivesAdapter.php');
  const project = read('lib/Controller/ProjectController.php');
  const members = read('lib/Controller/MembersController.php');
  const context = read('lib/Service/ContextService.php');

  assert.doesNotMatch(adapter, /includeObservers/);
  assert.doesNotMatch(adapter, /tier-active-/);
  assert.match(adapter, /\$this->groups->get\(\$projectGroup\)/);
  assert.match(adapter, /\$group\?->getUsers\(\)/);
  assert.match(project, /members\(\$uid, \$id, CollectivesAdapter::MEMBER_CAP\)/);
  assert.match(members, /members\(\(string\)\$this->userId, \$id, CollectivesAdapter::MEMBER_CAP\)/);
  assert.doesNotMatch(project + members, /MEMBER_CAP, true/);

  // members() always unions the project group; ContextService no longer lists members.
  assert.doesNotMatch(context, /collectives->members\(/);
  assert.doesNotMatch(context, /PHP_INT_MAX/);
});

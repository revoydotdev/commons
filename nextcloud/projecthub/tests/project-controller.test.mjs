// Static checks over the project PHP backend. php is not installed in this
// environment, so these assert structure and ordering in the source text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const routes = read('appinfo/routes.php');
const controller = read('lib/Controller/ProjectController.php');
const access = read('lib/Service/ProjectAccessService.php');
const exception = read('lib/Service/NotMemberException.php');
const adapter = read('lib/Service/CollectivesAdapter.php');
const data = read('lib/Service/ProjectDataService.php');
const template = read('templates/project.php');

/** Body of a PHP method: from its signature to the next sibling method signature. */
function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

test('routes declare project#show and project#data with id and widget constraints', () => {
  assert.match(routes, /'name' => 'project#show', 'url' => '\/p\/\{id\}', 'verb' => 'GET'/);
  assert.match(routes, /'name' => 'project#data', 'url' => '\/p\/\{id\}\/data\/\{widget\}', 'verb' => 'GET'/);
  assert.match(routes, /'widget' => 'docs\|files\|todos\|schedule\|chat\|activity\|assignments\|calendar'/);
  // Existing home routes must survive the edit.
  assert.match(routes, /'name' => 'home#links'/);
});

test('show and data both call requireMember before touching any data', () => {
  for (const name of ['show', 'data', 'widgets']) {
    const body = methodBody(controller, name);
    const gate = body.indexOf('->requireMember(');
    assert.ok(gate >= 0, `${name} must call requireMember`);
    for (const sink of ['dataService->', 'collectives->', 'initialState->', 'home->', 'config->']) {
      const at = body.indexOf(sink);
      if (at >= 0) {
        assert.ok(gate < at, `${name}: ${sink} used before requireMember`);
      }
    }
  }
});

test('show and data reject null userId with 401 before the gate', () => {
  for (const name of ['show', 'data', 'widgets']) {
    const body = methodBody(controller, name);
    const unauth = body.indexOf('STATUS_UNAUTHORIZED');
    assert.ok(unauth >= 0, `${name} must return 401 for a null user`);
    assert.ok(unauth < body.indexOf('->requireMember('), `${name}: 401 check must precede requireMember`);
  }
});

test('NotMemberException maps to 404 in both actions', () => {
  for (const name of ['show', 'data', 'widgets']) {
    const body = methodBody(controller, name);
    assert.match(body, /catch \(NotMemberException\)/, `${name} must catch NotMemberException`);
    assert.match(body, /catch \(NotMemberException\)\s*\{\s*return new DataResponse\(\[\], Http::STATUS_NOT_FOUND\);/);
  }
});

test('requireMember throws NotMemberException for non-members and unknown collectives', () => {
  const body = methodBody(access, 'requireMember');
  assert.match(body, /if \(\$collective === null\)/);
  assert.match(body, /throw new NotMemberException\(/);
  assert.match(exception, /class NotMemberException extends \\RuntimeException/);
  assert.match(exception, /namespace OCA\\ProjectHub\\Service;/);
});

test('data() whitelists widgets and returns 404 for anything else', () => {
  const body = methodBody(controller, 'data');
  assert.match(controller, /const WIDGETS = \['docs', 'todos', 'schedule', 'chat', 'activity', 'assignments', 'files', 'calendar'\];/);
  assert.match(controller, /in_array\(\$widget, self::WIDGETS, true\)/);
  assert.match(body, /in_array\(\$widget, self::WIDGETS, true\)\) \{\s*return new DataResponse\(\[\], Http::STATUS_NOT_FOUND\);/);
});

test('data() wraps each widget in a Throwable guard returning 500 with error flag', () => {
  const body = methodBody(controller, 'data');
  assert.match(body, /catch \(\\Throwable \$e\)/);
  assert.match(body, /new DataResponse\(\['error' => true\], Http::STATUS_INTERNAL_SERVER_ERROR\)/);
  // One dispatcher serves both the per-widget route and the batch.
  assert.match(body, /\$this->dataService->widget\(\$uid, \$collective, \$widget\)/);
});

test('widget() dispatches every batchable widget and the board and hill', () => {
  const body = methodBody(data, 'widget');
  for (const w of ['docs', 'todos', 'schedule', 'chat', 'activity', 'assignments', 'files', 'calendar', 'hill']) {
    assert.match(body, new RegExp(`'${w}' => \\$this->${w}\\(\\$uid, \\$c\\)`));
  }
  assert.match(body, /'board' => \$this->board->list\(\$uid, \$c, 3\)/);
  assert.match(body, /default => throw new \\InvalidArgumentException/);
});

test('widgets() answers one batch: per-widget ok/error, the whitelist, and no batch-wide failure', () => {
  const body = methodBody(controller, 'widgets');
  assert.match(controller, /private const BATCH = \[\.\.\.self::WIDGETS, 'board', 'hill'\];/);
  // Unknown names are refused before any work, like data().
  assert.match(body, /array_diff\(\$names, self::BATCH\) !== \[\]\) \{\s*return new DataResponse\(\[\], Http::STATUS_NOT_FOUND\);/);
  // Each widget gets its own guard, so one failure becomes {ok:false} and the rest still answer.
  assert.match(body, /foreach \(\$names as \$name\) \{\s*try \{\s*\$widgets\[\$name\] = \['ok' => true,/);
  assert.match(body, /\$widgets\[\$name\] = \['ok' => false, 'error' => 'server_error'\];/);
  assert.match(body, /return new DataResponse\(\['widgets' => \$widgets\]\);/);
  assert.ok(body.indexOf('->requireMember(') < body.indexOf('->widget('), 'widgets must gate before reading');
});

test('the widgets route is GET under /api with an id constraint', () => {
  assert.match(routes, /'name' => 'project#widgets', 'url' => '\/api\/p\/\{id\}\/widgets', 'verb' => 'GET'/);
});

test('show is NoAdminRequired and NoCSRFRequired and renders the project template', () => {
  const idx = controller.indexOf('function show(');
  const attrs = controller.slice(Math.max(0, idx - 200), idx);
  assert.match(attrs, /#\[NoAdminRequired\]/);
  assert.match(attrs, /#\[NoCSRFRequired\]/);
  const body = methodBody(controller, 'show');
  assert.match(body, /Util::addScript\('projecthub', 'projecthub-home'\)/);
  assert.match(body, /Util::addStyle\('projecthub', 'projecthub-home'\)/);
  assert.match(body, /new TemplateResponse\('projecthub', 'project'\)/);
  assert.match(body, /provideInitialState\('project'/);
  assert.match(body, /provideInitialState\('user'/);
});

test('collectives internals are touched only inside CollectivesAdapter', () => {
  assert.match(adapter, /OCA\\Collectives\\Service\\CollectiveService/);
  for (const [label, src] of [
    ['ProjectController', controller],
    ['ProjectDataService', data],
    ['ProjectAccessService', access],
  ]) {
    assert.doesNotMatch(src, /OCA\\Collectives\\/, `${label} must not reference Collectives internals`);
  }
});

test('CollectivesAdapter caps members at 12 and reports the full total', () => {
  assert.match(adapter, /MEMBER_CAP = 12/);
  assert.match(adapter, /'total' => count\(\$userMembers\)/);
});

test('template mounts the Vue root and carries a noscript note', () => {
  assert.match(template, /<div id="app-content">/);
  assert.match(template, /<div id="projecthub-home"><\/div>/);
  assert.match(template, /<noscript>/);
});

test('every PHP file declares strict_types and the OCA\\ProjectHub namespace', () => {
  const files = {
    controller, access, exception, adapter, data,
  };
  for (const [label, src] of Object.entries(files)) {
    assert.match(src, /^<\?php\n\ndeclare\(strict_types=1\);/, `${label} missing strict_types`);
    assert.match(src, /namespace OCA\\ProjectHub\\/, `${label} missing namespace`);
  }
});

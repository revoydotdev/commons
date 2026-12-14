// Static checks over ProjectController: page title and the files widget.
// php is not installed in this environment, so these assert source text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const controller = read('lib/Controller/ProjectController.php');
const data = read('lib/Service/ProjectDataService.php');

/** Body of a PHP method: from its signature to the next sibling method signature. */
function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

test('show() sets pageTitle from $collective name after requireMember', () => {
  const body = methodBody(controller, 'show');
  const gate = body.indexOf('->requireMember(');
  const title = body.indexOf("setParams(['pageTitle' => $collective['name']])");
  assert.ok(gate >= 0, 'show must call requireMember');
  assert.ok(title >= 0, "show must set pageTitle => $collective['name'] via setParams");
  assert.ok(gate < title, 'pageTitle must be set after requireMember');
});

test('show() still returns the projecthub/project TemplateResponse', () => {
  const body = methodBody(controller, 'show');
  assert.match(body, /new TemplateResponse\('projecthub', 'project'\)/);
  assert.match(body, /return \$response;/);
});

test('WIDGETS contains files', () => {
  assert.match(
    controller,
    /const WIDGETS = \['docs', 'todos', 'schedule', 'chat', 'activity', 'assignments', 'files', 'calendar'\];/,
  );
});

test('data() and widgets() dispatch through the widget() dispatcher with a files arm', () => {
  assert.match(methodBody(controller, 'data'), /\$this->dataService->widget\(\$uid, \$collective, \$widget\)/);
  assert.match(methodBody(controller, 'widgets'), /\$this->dataService->widget\(\$uid, \$collective, \$name\)/);
  assert.match(methodBody(data, 'widget'), /'files' => \$this->files\(\$uid, \$c\)/);
});

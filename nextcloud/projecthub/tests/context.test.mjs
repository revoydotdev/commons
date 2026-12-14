// Static checks for the project bar's context API and the in-hub tab routes.
// php is not installed locally; behaviour is exercised against the dev stack (dev/nextcloud/verify.sh).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const controller = read('lib/Controller/ContextController.php');
const service = read('lib/Service/ContextService.php');
const listener = read('lib/Listeners/LoadAssetsListener.php');
const project = read('lib/Controller/ProjectController.php');

test('tab routes exist and exclude the data endpoints', () => {
  assert.match(routes, /'url' => '\/p\/\{id\}\/\{tab\}'/);
  assert.match(routes, /'url' => '\/p\/\{id\}\/\{tab\}\/\{rest\}'/);
  assert.doesNotMatch(routes, /'tab' => '[^']*data/);
  assert.match(routes, /'name' => 'context#lookup', 'url' => '\/api\/context'/);
});

test('tab actions reuse show() so the membership gate cannot be bypassed', () => {
  for (const name of ['showTab', 'showTabPath']) {
    const at = project.indexOf(`function ${name}(`);
    assert.ok(at >= 0, name);
    assert.match(project.slice(at, at + 300), /return \$this->show\(\$id\)/);
  }
});

test('context lookup only searches the caller own collectives and 404s otherwise', () => {
  assert.match(service, /listForUser\(\$uid\)/);
  assert.match(controller, /STATUS_NOT_FOUND/);
  assert.match(controller, /APPS = \['collectives', 'spreed', 'files', 'deck', 'calendar'\]/);
});

test('context matching reuses ResourceResolver rather than duplicating its rules', () => {
  for (const call of ['talkRoom(', 'deckBoardId(', 'calendarUri(', 'matchesCalendarUri(', 'groupFolderId(']) {
    assert.ok(service.includes(call), call);
  }
  assert.doesNotMatch(service, /deck_boards|talk_rooms|dav_shares/);
});

test('bar assets load for collectives, spreed and files; Talk still never loads projecthub.css', () => {
  assert.match(listener, /\['collectives', 'spreed', 'files'\][\s\S]{0,80}\n?[\s\S]*addStyle\('projecthub', 'bar'\)/);
  const talk = listener.slice(listener.indexOf("elseif ($app === 'spreed')"));
  assert.doesNotMatch(talk, /addStyle\('projecthub', 'projecthub'\)/);
});

test('the project bar (Talk, Collectives, Files) lists the same tabs, in order, as the in-hub shell', () => {
  const shell = read('src/shell/Shell.vue');
  const shellTabs = [...shell.matchAll(/\{ key: '([a-z]+)', label: '([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`);
  const block = service.slice(service.indexOf('public const TABS'), service.indexOf('];', service.indexOf('public const TABS')));
  const barTabs = [...block.matchAll(/'([a-z]+)' => '([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(barTabs, shellTabs);
});

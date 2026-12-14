// Home page role badge (Chair / Active) on group cards. The render check runs the PHP harness
// (php, or docker php:8.3-cli); without either it is skipped and the source checks still run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const controller = read('lib/Controller/HomeController.php');
const template = read('templates/main.php');
// The landing's stylesheet is projecthub.css followed by projecthub-landing.css.
const css = `${read('css/projecthub.css')}\n${read('css/projecthub-landing.css')}`;
const tokens = read('css/tokens.css');

function buildCardsBody() {
  const start = controller.indexOf('private function buildCards(');
  const end = controller.indexOf('private function headerLogoUrl(', start);
  return controller.slice(start, end);
}

test('controller fetches the viewer groups once and derives each card role from them', () => {
  const body = buildCardsBody();
  assert.equal(body.match(/getUserGroupIds\(/g)?.length, 1, 'one getUserGroupIds call per request');
  assert.match(body, /\$viewerGroups = \$viewer === null \? \[\] : array_values\(\$this->groupManager->getUserGroupIds\(\$viewer\)\);/);
  assert.match(body, /'role' => self::roleFor\(\$viewerGroups, MembersService::pickGroup\(\$groupsById\[\(int\)\$id\] \?\? \[\]\)\),/);
  assert.equal(body.match(/groupsForMany\(/g)?.length, 1, 'one batched group query per request');
  assert.ok(body.indexOf('getUserGroupIds(') < body.indexOf('foreach ($collectives'), 'group lookup happens before the per-card loop');
});

test('roleFor uses the policy helpers, not inline group-name strings', () => {
  const start = controller.indexOf('public static function roleFor(');
  const fn = controller.slice(start, controller.indexOf('\n    }\n', start));
  assert.match(fn, /WorkingGroupRolePolicy::isEffectiveChair\(\$viewerGroups, \$projGroup\)/);
  assert.match(fn, /WorkingGroupRolePolicy::activeGroup\(\$projGroup\)/);
  assert.match(fn, /return 'chair';/);
  assert.match(fn, /\? 'active' : null;/);
  assert.doesNotMatch(fn, /chair-|tier-active-|proj-/, 'no string building inline');
});

test('template renders the badge only for chair and active, after the Private label', () => {
  assert.match(template, /<span class="ph-role ph-role--<\?php p\(\$c\['role'\]\); \?>"><\?php p\(\$c\['role'\] === 'chair' \? 'Chair' : 'Active'\); \?><\/span>/);
  assert.match(template, /<\?php if \(!empty\(\$c\['role'\]\)\) \{ \?>/);
  assert.ok(template.indexOf('ph-private') < template.indexOf('ph-role ph-role--'), 'badge follows the Private label');
});

test('badge colours are design tokens defined for light and dark themes', () => {
  for (const tok of ['--ph-color-primary', '--ph-color-primary-contrast', '--ph-color-success']) {
    assert.match(css, new RegExp(`var\\(${tok}\\)`));
    assert.match(tokens, new RegExp(`${tok}:`));
  }
  assert.match(css, /#projecthub-app \.ph-role--chair \{[^}]*var\(--ph-color-primary-contrast\)/);
  assert.match(css, /#projecthub-app \.ph-role--active \{[^}]*var\(--ph-color-success\)/);
  assert.match(css, /#projecthub-app\.ph-layout-list \.ph-role \{ margin: 0; flex-shrink: 0; \}/);
});

const hasPhp = spawnSync('php', ['-v']).status === 0;
const hasDocker = !hasPhp && spawnSync('docker', ['version', '--format', '{{.Server.Version}}']).status === 0;
const phpRun = hasPhp
  ? spawnSync('php', ['tests/render-template.php'], { cwd: appDir, encoding: 'utf8' })
  : hasDocker
    ? spawnSync('docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, '-w', '/a', 'php:8.3-cli-alpine', 'php', 'tests/render-template.php'], { encoding: 'utf8' })
    : null;

test('rendered home: chair and active badges appear, observer and null do not', { skip: phpRun === null ? 'php and docker are not available' : false }, () => {
  assert.equal(phpRun.status, 0, phpRun.stderr);
  assert.match(phpRun.stdout, /template render OK/);
});

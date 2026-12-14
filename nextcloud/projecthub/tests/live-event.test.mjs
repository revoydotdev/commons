// "Join the live event" button on the home page (app config `live_event`). Source checks always run;
// the parse check runs the real PHP through php or docker php:8.3-cli and is skipped without either.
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

test('index passes liveEvent to the template', () => {
  assert.match(controller, /'liveEvent' => \$this->userId === null \? null : \$this->liveEvent\(\$this->userId\),/);
});

test('button is for global admins and the room owners/moderators only', () => {
  const body = controller.slice(controller.indexOf('private function liveEvent('), controller.indexOf('public static function parseLiveEvent('));
  assert.match(body, /\$this->groupAdmin->isAdmin\(\$userId\)/);
  assert.match(body, /'talk_attendees'/);
  assert.match(body, /\[1, 2\], IQueryBuilder::PARAM_INT_ARRAY/);
  assert.match(body, /'spreed\.Page\.showCall'/);
  assert.match(body, /catch \(\\Throwable \$e\)/, 'a lookup failure hides the button instead of breaking the page');
});

test('template escapes every value and replaces the featured row only when the button shows', () => {
  const i = template.indexOf('<section class="ph-live"');
  assert.ok(i > 0);
  const block = template.slice(i, template.indexOf('</section>', i));
  assert.doesNotMatch(block, /print_unescaped|<\?=/);
  for (const k of ['url', 'label', 'name']) assert.match(block, new RegExp(`p\\(\\$live\\['${k}'\\]\\)`));
  assert.match(template, /<\?php \} elseif \(!empty\(\$featuredCards\)\) \{ \?>/);
});

test('css styles the button and respects reduced motion', () => {
  assert.match(css, /\.ph-live-btn \{/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ #projecthub-app \.ph-live-dot \{ animation: none; \}/);
});

function php() {
  if (spawnSync('php', ['-v']).status === 0) return ['php'];
  if (spawnSync('docker', ['image', 'inspect', 'php:8.3-cli']).status === 0) {
    return ['docker', 'run', '--rm', '-i', '-v', `${appDir}:/app:ro`, 'php:8.3-cli', 'php'];
  }
  return null;
}

test('parseLiveEvent accepts a token, rejects junk, honours until', (t) => {
  const bin = php();
  if (!bin) { t.skip('no php or php:8.3-cli image'); return; }
  const body = controller.slice(controller.indexOf('public static function parseLiveEvent('));
  const fn = body.slice(0, body.indexOf('\n    }\n') + 6).replace('public static function', 'function');
  const code = `<?php ${fn}
$now = strtotime('2026-12-03T16:00:00-05:00');
echo json_encode([
  parseLiveEvent('', $now),
  parseLiveEvent('{"token":"kukhd5h7"}', $now),
  parseLiveEvent('{"token":"kukhd5h7","label":"  Showcase  ","until":"2026-12-03T18:30:00-05:00"}', $now),
  parseLiveEvent('{"token":"kukhd5h7","until":"2026-12-03T15:00:00-05:00"}', $now),
  parseLiveEvent('{"token":"../x"}', $now),
  parseLiveEvent('not json', $now),
  parseLiveEvent('{"token":"kukhd5h7","until":"garbage"}', $now),
]);`;
  const r = spawnSync(bin[0], [...bin.slice(1)], { input: code, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [
    null,
    { token: 'kukhd5h7', label: '' },
    { token: 'kukhd5h7', label: 'Showcase' },
    null, null, null, null,
  ]);
});

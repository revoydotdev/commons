import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const barCss = fs.readFileSync(new URL('../css/bar.css', import.meta.url), 'utf8');
const patch = fs.readFileSync(new URL('../../spreed-project-chat/patches/0001-project-room-chat-sidebar.patch', import.meta.url), 'utf8');
const barJs = fs.readFileSync(new URL('../src/bar/bar.js', import.meta.url), 'utf8');

test('the Talk patch keys on the body class the bar sets', () => {
  // useProjectRoom() watches body.ph-app-spreed; bar.js must keep adding it.
  assert.match(patch, /const CLASS = 'ph-app-spreed'/);
  assert.match(barJs, /`ph-app-\$\{app\}`/);
});

test('the Talk patch adds a Chat tab ahead of Participants and a project-room stage', () => {
  assert.match(patch, /v-if="isInCall \|\| chatInSidebar"/);
  assert.match(patch, /v-else-if="chatInSidebar"/);
  assert.match(patch, /projectChat/);
  assert.match(patch, /top-bar__call/);
});

test('bar.css keeps the Plinth header logo on project pages, Talk included', () => {
  assert.doesNotMatch(barCss, /#header \.header-start\s*\{[^}]*display:\s*none/);
  assert.doesNotMatch(barCss, /#header \.header-start > a:first-child/);
  assert.doesNotMatch(barCss, /#nextcloud[^{]*\{[^}]*display:\s*none/);
  assert.match(barCss, /body\.ph-in-project #header \.app-menu/);
});

test('HomeController never passes logoUrl (it would hijack the header logo link)', () => {
  const php = fs.readFileSync(new URL('../lib/Controller/HomeController.php', import.meta.url), 'utf8')
  assert.doesNotMatch(php, /'logoUrl'\s*=>/)
})

test('tokens.css hides the app launcher on every page but never the logo', () => {
  const tokens = fs.readFileSync(new URL('../css/tokens.css', import.meta.url), 'utf8')
  assert.match(tokens, /#header #header-start__appmenu/)
  assert.doesNotMatch(tokens, /#nextcloud[^{]*\{[^}]*display:\s*none/)
})

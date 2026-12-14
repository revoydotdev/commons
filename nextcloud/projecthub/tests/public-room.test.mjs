import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const service = read('lib/Service/PublicRoomService.php');
const controller = read('lib/Controller/PublicRoomController.php');
const resolver = read('lib/Service/ResourceResolver.php');
const patch = fs.readFileSync(new URL('../../spreed-project-chat/patches/0004-public-link.patch', import.meta.url), 'utf8');

test('public-room routes: the status GET and the 1.41.0 Use Password POST', () => {
  assert.match(routes, /'publicRoom#status',\s*'url' => '\/api\/public-room',\s*'verb' => 'GET'/);
  assert.match(routes, /'publicRoom#password',\s*'url' => '\/api\/public-room\/password',\s*'verb' => 'POST'/);
  assert.doesNotMatch(routes, /publicRoom#(create|rotatePassword)/);
});

test('the controller keeps the CSRF check and rate-limits the password toggle', () => {
  assert.doesNotMatch(controller, /NoCSRFRequired/);
  assert.match(controller, /UserRateLimit[\s\S]*?function password\(/);
});

test('only global admins get the link, and only for a group chat they can see', () => {
  assert.match(service, /function status[\s\S]*?isAdmin\(\$uid\)/);
  assert.match(service, /'room' => \$project === null \? null : \$this->linkFor\(\$token\)/);
});

test('1.41.0: Use Password is global-admin only, generates a fresh password, never sets a Waiting Room', () => {
  assert.match(service, /function setUsePassword[\s\S]*?isAdmin\(\$uid\)[\s\S]*?projectForRoom/);
  assert.match(service, /\$password = \$on \? \$this->newPassword\(\) : ''/);
  assert.match(service, /->generate\(20,/);
  assert.doesNotMatch(service, /setLobby|createConversation\(/);
});

test('the resolver never picks a public room as the group chat', () => {
  assert.match(resolver, /publicRoomTokens\(\)/);
  assert.match(resolver, /str_starts_with\(\$key, 'public_room\.'\)/);
  assert.match(service, /public const KEY = 'public_room\.'/);
});

test('Talk patch 0004 adds the button to project chats only, outside calls', () => {
  assert.match(patch, /\+\+\+ b\/src\/components\/TopBar\/PublicLinkButton\.vue/);
  assert.match(patch, /<PublicLinkButton v-if="!isInCall" :token="token" \/>/);
  assert.match(patch, /\/apps\/projecthub\/api\/public-room/);
  assert.match(patch, /v-if="canManage"/);
});

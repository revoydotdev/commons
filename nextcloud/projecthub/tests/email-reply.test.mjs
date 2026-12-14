// Reply by email, Nextcloud side (spec project-notifications WP 3-A): static
// checks over the PHP source plus the pure token and decision rules run under
// php or the php:8.3-cli-alpine image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const info = read('appinfo/info.xml');
const ctrl = read('lib/Controller/EmailReplyController.php');
const base = read('lib/Controller/InternalApiController.php');
const poster = read('lib/Service/EmailReplyPoster.php');
const tokens = read('lib/Service/ReplyTokenService.php');
const feed = read('lib/Service/BoardEventFeed.php');
const board = read('lib/Service/BoardService.php');
const mig = read('lib/Migration/Version1301Date20261124000000.php');
const job = read('lib/BackgroundJob/PurgeReplyTokens.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) (?:static )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

function runPhp() {
  const args = ['tests/php/reply-harness.php'];
  let r = spawnSync('php', args, { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', ...args], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('route: POST /internal/email-reply, session-less, guard first', () => {
  assert.match(routes, /'name' => 'emailReply#post', 'url' => '\/internal\/email-reply', 'verb' => 'POST'/);
  const head = ctrl.slice(ctrl.indexOf('function post(') - 120, ctrl.indexOf('function post('));
  assert.match(head, /#\[PublicPage\]/);
  assert.match(head, /#\[NoCSRFRequired\]/);
  const body = methodBody(ctrl, 'post');
  const guard = body.indexOf('$this->guard($body)');
  assert.ok(guard >= 0);
  for (const use of ['$body[', '$this->poster->']) assert.ok(body.indexOf(use) > guard, use);
  assert.doesNotMatch(ctrl, /getParam\(|getParams\(|\$_POST|\$_GET/);
});

test('its own secret and kill switch, default off', () => {
  assert.match(ctrl, /class EmailReplyController extends InternalApiController/);
  assert.match(methodBody(ctrl, 'secretKey'), /return 'email_reply_secret';/);
  assert.match(methodBody(ctrl, 'mode'), /'email_reply_mode', 'off'/);
  assert.match(methodBody(base, 'guard'), /\$this->mode\(\) === 'off'/);
  assert.match(methodBody(base, 'guard'), /getValueString\('projecthub', \$this->secretKey\(\), ''\)/);
});

test('tokens: random, hashed at rest, never logged in clear', () => {
  assert.match(methodBody(tokens, 'generate'), /random_bytes\(16\)/);
  const mint = methodBody(tokens, 'mint');
  assert.match(mint, /'token_hash' => \$qb->createNamedParameter\(self::hash\(\$token\)\)/);
  assert.doesNotMatch(mint, /'token' =>/);
  assert.match(methodBody(tokens, 'find'), /eq\('token_hash', \$qb->createNamedParameter\(self::hash\(\$token\)\)\)/);
  for (const src of [tokens, poster, ctrl, feed, base]) {
    for (const m of src.matchAll(/logger->\w+\(([^;]*)\);/g)) {
      assert.doesNotMatch(m[1], /\$token\b|\$row\[|\$text|\$from|\$email|\$secret|\$raw|\$body/, m[0]);
    }
  }
  // Audit and logs carry only the 8-character hash prefix.
  assert.match(poster, /ReplyTokenService::logRef\(/);
  assert.match(poster, /new CriticalActionPerformedEvent\(/);
  assert.match(poster, /'token' => \$ref/);
});

test('use counting is atomic and bounded', () => {
  const use = methodBody(tokens, 'recordUse');
  assert.match(use, /createFunction\('use_count \+ 1'\)/);
  assert.match(use, /lt\('use_count', 'max_uses'\)/);
  assert.match(use, /isNull\('revoked_at'\)/);
});

test('collect mints a token per recipient when the reply switch admits them', () => {
  const c = methodBody(feed, 'collect');
  assert.match(c, /BoardRecipientPolicy::replyEnabledFor\(\$replyMode, \$pilot, \$uid\)/);
  assert.match(c, /\$this->tokens->mint\(\$uid, \$email, \$postId, \$parentId, \$eventKey, \$now\)/);
  assert.match(c, /'canReply' => \$token !== null && BoardRecipientPolicy::mayReply\(\$projectGroups, \$callerGroups, \$instanceAdmin\)/);
  assert.match(c, /'email_reply_mode', 'off'/);
});

test('poster: permission is evaluated on arrival, never from the token', () => {
  const p = methodBody(poster, 'post');
  // Membership through the user's own Collectives list, the post's project now.
  assert.match(p, /\$this->feed->projectForPost\(\$postId\)/);
  assert.match(p, /\$this->collectives->findForUser\(\$uid, \$projectId\)/);
  assert.match(p, /BoardRecipientPolicy::mayReply\(/);
  assert.match(p, /\$this->resolver->groupsFor\(\$projectId\)/);
  assert.match(p, /hash_equals\(\(string\)\$row\['recipient_email'\], ReplyTokenService::canonicalEmail\(\$from\)\)/);
  // Idempotent per inbound message: claimed before posting, released on failure.
  assert.ok(p.indexOf('claimReply(') < p.indexOf('->commentAs('));
  assert.match(p, /releaseReply\(\$inboundHash\)/);
  assert.match(p, /->commentAs\(\$uid, \$c, \$postId, \$body\['text'\], self::SUFFIX\)/);
  assert.doesNotMatch(poster, /setVolatileActiveUser|IUserSession|setUserId/);
});

test('commentAs: same writer as the web form, tier always enforced, suffix after the length check', () => {
  const w = methodBody(board, 'writeComment');
  // The suffix counts toward the limit: it is passed to the check, then appended.
  assert.match(w, /validateComment\(\$text, \$suffix\)/);
  assert.ok(w.indexOf('validateComment(') < w.indexOf('$text .= $suffix'));
  assert.match(w, /if \(\$alwaysTiered\) \{\s*if \(!BoardRecipientPolicy::mayReply\(/);
  assert.match(methodBody(board, 'commentAs'), /writeComment\(\$uid, \$c, \$postId, \$text, \$suffix, true\)/);
  assert.match(methodBody(board, 'comment'), /writeComment\(\$uid, \$c, \$postId, \$text, '', false\)/);
});

test('schema, purge job and version', () => {
  assert.match(mig, /createTable\('projecthub_reply_tokens'\)/);
  assert.match(mig, /addUniqueIndex\(\['token_hash'\]/);
  assert.match(mig, /addIndex\(\['event_key', 'uid'\]/);
  assert.match(mig, /createTable\('projecthub_reply_posts'\)/);
  assert.match(mig, /addUniqueIndex\(\['inbound_hash'\]/);
  assert.match(info, /<job>OCA\\ProjectHub\\BackgroundJob\\PurgeReplyTokens<\/job>/);
  assert.match(job, /setInterval\(86400\)/);
  assert.match(job, /->purge\(\$this->time->getTime\(\)\)/);
});

test('token format and encoding', opts, () => {
  assert.equal(out.token.allValid, true);
  assert.equal(out.token.unique, true);
  assert.equal(out.token.len, 26);
  assert.equal(out.token.zero, 'a'.repeat(26));
  assert.equal(out.token.ones, `h${'7'.repeat(25)}`);
  assert.deepEqual(out.token.formats, [true, false, false, false, false, false, false]);
  assert.equal(out.token.logRef, out.token.hash.slice(0, 8));
  assert.deepEqual(out.constants, { ttl: 14 * 86400, maxUses: 10, purgeAfter: 30 * 86400 });
});

test('sender canonicalisation', opts, () => {
  assert.deepEqual(out.canonical, ['testuser@gmail.com', 'testuser+board@gmail.com', 'test.user@example.org', 'nobody']);
});

test('token state', opts, () => {
  assert.deepEqual(out.state, ['ok', 'expired', 'exhausted', 'revoked', 'revoked']);
});

test('reply decision order', opts, () => {
  assert.deepEqual(out.outcome, {
    ok: null,
    notFound: 'token_invalid',
    duplicateBeforeExpiry: 'duplicate',
    expired: 'token_expired',
    revoked: 'token_invalid',
    exhausted: 'token_invalid',
    unsupported: 'unsupported_type',
    sender: 'sender_mismatch',
    disabled: 'disabled',
    userDisabled: 'forbidden',
    archivedOrGone: 'forbidden',
    removedMember: 'forbidden',
    observer: 'forbidden_observer',
    closed: 'comments_closed',
    tooLong: 'too_long',
    empty: 'empty_body',
  });
});

test('reply text: cleaned, room pings neutralised, the suffix counts toward the limit', opts, () => {
  assert.deepEqual(out.text[0], { text: 'Thanks @​all, see you @​HERE.', error: null });
  assert.deepEqual(out.text[1], { text: '', error: 'empty_body' });
  assert.equal(out.text[2], 'too_long');
  assert.equal(out.text[3], 'too_long'); // 1000 + 17-char suffix
  assert.equal(out.text[4], 'too_long'); // 984 + 17 = 1001
  assert.equal(out.text[5], null); // 983 + 17 = 1000
  assert.equal(out.text[6], 'mail@example.org');
  assert.equal(out.text[7], 'ops@all.example');
  assert.equal(out.suffix, '\n\n(sent by email)');
  assert.deepEqual(out.inbound, [true, false, false, false]);
});

// Links in notification emails come from one helper that always yields the
// apex host, never the (loopback) request host and never www. Pure PHP harness
// under php or the php:8.3-cli-alpine image, plus static wiring checks.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function runPhp() {
  let r = spawnSync('php', ['tests/php/public-links-harness.php'], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', 'tests/php/public-links-harness.php'], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };
const APEX = 'https://example.org';

test('every link is on the apex host whatever host the request arrived on', opts, () => {
  const expected = {
    project: `${APEX}/cloud/index.php/apps/projecthub/p/7`,
    post: `${APEX}/cloud/index.php/apps/projecthub/p/7/board/42`,
    chat: `${APEX}/cloud/index.php/call/abc123`,
    route: `${APEX}/cloud/index.php/apps/deck/`,
  };
  for (const host of Object.keys(out.perHost)) assert.deepEqual(out.perHost[host], expected, host);
  assert.equal(out.defaultBase, APEX);
});

test('an unregistered route falls back to a fixed path on the apex host', opts, () => {
  assert.deepEqual(out.fallback, {
    project: `${APEX}/index.php/apps/projecthub/p/9`,
    route: `${APEX}/index.php/apps/calendar/`,
    chat: `${APEX}/index.php/call/a%20b`,
  });
});

test('public_base_url is honoured but never www, never http, never garbage', opts, () => {
  const proj = '/cloud/index.php/apps/projecthub/p/1';
  assert.deepEqual(out.configured, ['https://example.org' + proj, 'https://example.org' + proj, APEX + proj, APEX + proj]);
  assert.deepEqual(out.normalize, [
    APEX, APEX, APEX, 'https://example.org', APEX, APEX, APEX, 'https://example.org:8443',
  ]);
});

test('onBase re-roots absolute URLs and paths, keeping query and fragment', opts, () => {
  assert.deepEqual(out.onBase, [
    'https://a.org/cloud/x?a=1#f',
    'https://a.org/cloud/x',
    'https://a.org/cloud/x',
    'https://a.org/',
  ]);
});

test('the feed, the digest collector and the reply poster build links only through PublicLinks', () => {
  const feed = read('lib/Service/BoardEventFeed.php');
  const digest = read('lib/Service/DigestCollector.php');
  const poster = read('lib/Service/EmailReplyPoster.php');
  for (const src of [feed, digest]) {
    assert.doesNotMatch(src, /linkToRouteAbsolute|getAbsoluteURL|IURLGenerator/);
    assert.match(src, /private PublicLinks \$links/);
  }
  assert.match(poster, /\$this->feed->postUrl\(/);
  assert.match(poster, /\$this->feed->projectUrl\(/);
  assert.doesNotMatch(poster, /linkToRouteAbsolute|getAbsoluteURL/);
});

// Talk meeting invitation email: TalkMeeting helpers, the mail template gate, plain-text parity and wiring.
// PHP runs through tests/php/talk-invite-harness.php (php, or docker php:8.3-cli-alpine).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const harness = 'tests/php/talk-invite-harness.php';
const [cmd, args] = hasPhp
  ? ['php', [harness]]
  : ['docker', ['run', '--rm', '-v', `${appDir}../:/a:ro`, '-w', '/a/projecthub', 'php:8.3-cli-alpine', 'php', harness]];
const out = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('a Talk invitation gets Join, both times, repeat, and four add-to-calendar links', () => {
  const { html, plain } = out.talk;
  assert.match(html, />Join meeting<\/a>/);
  // Commons 1.26.0: through /join, so logged-out members are sent to the portal login and back
  assert.match(plain, /Join meeting: https:\/\/example\.org\/cloud\/apps\/projecthub\/join\/abc123xyz\n/);
  assert.match(plain, /Time: .*3:00 - 4:30 PM UTC \/ .*3:00 - 4:30 PM WET \(Europe\/Lisbon\)/);
  assert.match(html, /href="https:\/\/example\.org\/cloud\/settings\/user#vue-timezone-section">Set your default time zone<\/a>/);
  assert.match(plain, /Repeats: Every 2 weeks/);
  for (const label of ['Google Calendar', 'Outlook.com', 'Microsoft 365', 'Apple Calendar']) {
    assert.ok(html.includes(`>${label}</a>`), `html has ${label}`);
    assert.ok(plain.includes(`${label}: https://`), `plain has ${label}`);
  }
  assert.match(plain, /recur=RRULE%3AFREQ%3DWEEKLY%3BINTERVAL%3D2/);
  assert.match(plain, /Outlook links add the first meeting only/);
});

test('HTML and plain text carry the same links', () => {
  const hrefs = [...out.talk.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replaceAll('&amp;', '&'));
  assert.equal(hrefs.length, 6);
  for (const h of hrefs) assert.ok(out.talk.plain.includes(h), h.slice(0, 60));
});

test('unknown recipient zone falls back to the event zone, then to UTC alone', () => {
  assert.match(out.noRecipientZone.plain, /Time: .*UTC \/ .*CST \(America\/Chicago\)/);
  assert.doesNotMatch(out.noRecipientZone.plain, /Repeats:|first meeting only/);
  assert.match(out.noRecipientZone.plain, /Join meeting/);
  assert.match(out.utcOnly.plain, /^Time: .*PM UTC$/m);
});

test('all-day events show the original calendar date without converting zones', () => {
  assert.match(out.allDay.plain, /^Time: Sat, Nov 14, 2026$/m);
});

test('everything else stays stock', () => {
  for (const k of ['otherEmail', 'otherEvent', 'cancel', 'noContext']) {
    assert.doesNotMatch(out[k].html, /Join meeting|Add to calendar/, k);
    assert.doesNotMatch(out[k].plain, /Join meeting|Add to calendar/, k);
  }
});

test('joinUrl accepts only call links on our own host', () => {
  assert.deepEqual(out.joinUrl, [
    'https://example.org/cloud/index.php/call/abc123xyz',
    null, null, null, null,
    'https://example.org/cloud/call/abc123xyz/',
  ]);
});

test('whenIn formats the organizer and recipient zones', () => {
  assert.deepEqual(out.whenIn, [
    'Sat, Nov 14, 2026, 9:00 - 10:30 AM CST (America/Chicago)',
    'Sat, Nov 14, 2026, 3:00 - 4:30 PM UTC',
    'Sat, Nov 14, 2026, 3:00 PM - Sun, Nov 15, 2026, 1:00 AM WET (Europe/Lisbon)',
    'Sat, Nov 14, 2026',
  ]);
});

test('validZone rejects automatic, junk and empty', () => {
  assert.deepEqual(out.validZone, ['Europe/Lisbon', null, null, null]);
});

test('signed .ics payload round-trips and rejects tampering', () => {
  assert.deepEqual(out.signed, { roundTrip: true, wrongSecret: true, tamperedPayload: true, tamperedSig: true, empty: true });
});

test('inline images: an untyped logo gets its real type from its bytes, typed and non-image parts are left alone', () => {
  assert.deepEqual(out.inlineImages, { logo: 'image/png', typed: 'image/jpeg', junk: 'application/octet-stream' });
});

test('wiring: dav type, listener on SabrePluginAuthInitEvent, public ics route, no info.xml sabre block', () => {
  const info = read('../appinfo/info.xml');
  assert.match(info, /<types>\s*<dav\/>\s*<\/types>/);
  assert.doesNotMatch(info, /<sabre>/);
  assert.match(read('../lib/AppInfo/Application.php'), /registerEventListener\(SabrePluginAuthInitEvent::class, InviteCaptureListener::class\)/);
  assert.match(read('../appinfo/routes.php'), /invite#ics/);
  assert.match(read('../lib/Controller/InviteController.php'), /#\[PublicPage\]/);
});

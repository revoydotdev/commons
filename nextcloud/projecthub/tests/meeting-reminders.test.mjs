// Meeting notices (1.26.0): reminder timing, the /join link, and the wiring that makes them run.
// PHP runs through tests/php/meeting-reminders-harness.php (php, or docker php:8.3-cli-alpine).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const harness = 'tests/php/meeting-reminders-harness.php';
const [cmd, args] = hasPhp
  ? ['php', [harness]]
  : ['docker', ['run', '--rm', '-v', `${appDir}../:/a:ro`, '-w', '/a/projecthub', 'php:8.3-cli-alpine', 'php', harness]];
const out = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('24 h and 1 h reminders fire at their moment, for 30 minutes, and never after the start', () => {
  const d = out.due;
  assert.deepEqual(d.scheduledLongBefore_at24h, ['24h']);
  assert.deepEqual(d.scheduledLongBefore_at24hPlus29m, ['24h']);
  assert.deepEqual(d.scheduledLongBefore_at24hPlus31m, []);
  assert.deepEqual(d.scheduledLongBefore_at1h, ['1h']);
  assert.deepEqual(d.scheduledLongBefore_at2h, []);
  assert.deepEqual(d.afterStart, []);
});

test('a reminder whose moment came before the meeting was scheduled is skipped', () => {
  assert.deepEqual(out.due.scheduled3hBefore_at1h, ['1h']);
  assert.deepEqual(out.due.scheduled3hBefore_any24h, []);
  assert.deepEqual(out.due.scheduled30mBefore_at1hWindow, []);
});

test('the "scheduled" notice goes out once, only while fresh and before the meeting', () => {
  assert.deepEqual(out.scheduledDue, { fresh: true, stale: false, noNext: false, past: false });
  assert.deepEqual(out.phrase, ['is tomorrow', 'starts in 1 hour', 'was scheduled']);
});

test('join links go through /apps/projecthub/join on the same host and webroot', () => {
  assert.deepEqual(out.join, [
    'https://example.org/cloud/apps/projecthub/join/room1234',
    'https://example.org/cloud/apps/projecthub/join/abc123xyz',
    null,
    null,
  ]);
  assert.deepEqual(out.token, ['gbs294tb', null]);
});

test('/join sends logged-in users to the call and everyone else through the portal SSO', () => {
  const routes = read('../appinfo/routes.php');
  assert.match(routes, /\['name' => 'join#join', 'url' => '\/join\/\{token\}', 'verb' => 'GET'\]/);
  const c = read('../lib/Controller/JoinController.php');
  assert.match(c, /#\[PublicPage\]/);
  assert.match(c, /preg_match\('\/\^\[a-z0-9\]\{4,30\}\$\/', \$token\)/);
  assert.match(c, /linkToRouteAbsolute\('spreed\.Page\.showCall', \['token' => \$token\]\)/);
  assert.match(c, /if \(\$this->userSession->isLoggedIn\(\)\) \{\n\s+return new RedirectResponse\(\$call\);/);
  // the portal login page reads this to say "Log In to Continue to Call"
  assert.match(c, /INTENT_COOKIE = 'commons_login_intent'/);
  assert.match(c, /setcookie\(self::INTENT_COOKIE, 'call', \[[\s\S]*'path' => '\/',[\s\S]*'httponly' => false,/);
  assert.ok(c.indexOf('setcookie(') > c.indexOf('isLoggedIn()'), 'only logged-out visitors get the cookie');
  assert.match(c, /'user_oidc\.login\.login',\n\s+\['providerId' => \$provider, 'redirectUrl' => \$call\]/);
});

test('the job, listener, tables and notifier are wired', () => {
  const info = read('../appinfo/info.xml');
  assert.match(info, /<job>OCA\\ProjectHub\\BackgroundJob\\MeetingReminders<\/job>/);
  const app = read('../lib/AppInfo/Application.php');
  assert.match(app, /registerEventListener\(CalendarObjectCreatedEvent::class, MeetingCalendarListener::class\)/);
  assert.match(app, /registerEventListener\(CalendarObjectUpdatedEvent::class, MeetingCalendarListener::class\)/);
  const mig = read('../lib/Migration/Version1302Date20261201000000.php');
  assert.match(mig, /addUniqueIndex\(\['meeting_id', 'occurrence', 'kind', 'recipient'\], 'ph_meet_send'\)/);
  const n = read('../lib/Notification/Notifier.php');
  assert.match(n, /MeetingReminderService::NOTIFY_OBJECT\) \{\n\s+return \$this->prepareMeeting\(\$notification\);/);
  const svc = read('../lib/Meeting/MeetingReminderService.php');
  // claim before send, so a crash between the two never sends twice
  assert.ok(svc.indexOf('if (!$this->claim(') < svc.indexOf('$this->notify($uid'));
  // attendees who declined get nothing; only the organizer's own copy is tracked
  assert.match(svc, /strcasecmp\(\(string\)\(\$attendee\['PARTSTAT'\] \?\? ''\), 'DECLINED'\) === 0/);
  assert.match(svc, /strtolower\(\(string\)\$owner->getEMailAddress\(\)\) !== \$organizer/);
  assert.match(svc, /'meeting_reminders', 'on'\) !== 'off'/);
});

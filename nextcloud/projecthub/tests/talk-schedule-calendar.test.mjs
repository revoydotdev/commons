// Set Up a Meeting has no Calendar dropdown: the meeting goes to the room's group calendar, or silently to
// upstream's default when there is none (spreed patches 0007 and 0008).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { pickMeetingCalendar } from '../../spreed-project-chat/overlay/src/utils/pickMeetingCalendar.ts';

const patch = (name) => fs.readFileSync(new URL(`../../spreed-project-chat/patches/${name}`, import.meta.url), 'utf8');
const noDropdown = patch('0008-schedule-meeting-no-calendar-dropdown.patch');
const custom = patch('0007-schedule-meeting-custom-repeat.patch');

const cal = (uri) => ({ uri });
const writable = [cal('personal'), cal('contact_birthdays'), cal('podcast-working-group'), cal('board')];

test('project room: the group calendar is used', () => {
  assert.equal(pickMeetingCalendar(writable, 'podcast-working-group', 'personal').uri, 'podcast-working-group');
});

test('project room: the owner copy beats a calendar shared into the account', () => {
  const both = [cal('board_shared_by_pat'), cal('board')];
  assert.equal(pickMeetingCalendar(both, 'board', 'personal').uri, 'board');
  assert.equal(pickMeetingCalendar([cal('board_shared_by_pat')], 'board', 'personal').uri, 'board_shared_by_pat');
});

test('fallback: no project calendar (non-project conversation) uses the default', () => {
  assert.equal(pickMeetingCalendar(writable, null, 'board').uri, 'board');
  assert.equal(pickMeetingCalendar(writable, undefined, 'personal').uri, 'personal');
});

test('fallback: lookup failed (null project) and no default uses the first writable calendar', () => {
  assert.equal(pickMeetingCalendar(writable, null, null).uri, 'personal');
  assert.equal(pickMeetingCalendar([cal('a'), cal('b')], null, 'gone').uri, 'a');
});

test('fallback: the project calendar is not writable for this user, so the default applies', () => {
  assert.equal(pickMeetingCalendar([cal('personal'), cal('board')], 'podcast-working-group', 'board').uri, 'board');
});

test('nothing writable gives null (the dialog is then not offered)', () => {
  assert.equal(pickMeetingCalendar([], 'x', 'y'), null);
});

test('the dialog renders no calendar picker and submits the picked uri', () => {
  assert.match(noDropdown, /-\s+<NcSelect\n-\s+id="schedule_meeting_select"/);
  assert.doesNotMatch(noDropdown, /^\+.*NcSelect/m);
  assert.match(noDropdown, /\+\s+calendarUri: selectedCalendar\.value\.uri,/);
  assert.match(noDropdown, /\+const selectedCalendar = computed\(\(\) => pickMeetingCalendar\(/);
});

test('the server accepts a missing calendar uri and falls back to the first writable calendar', () => {
  assert.match(noDropdown, /\+\s+public function scheduleMeeting\(int \$start, \?string \$calendarUri = null,/);
  assert.match(noDropdown, /\$calendarUri === null \|\| \$calendarUri === ''/);
  assert.match(noDropdown, /instanceof ICreateFromString/);
  assert.match(noDropdown, /getUri\(\) === 'personal'/);
});

test('custom repeat: the dialog sends interval and unit, the server validates through MeetingRecurrence', () => {
  assert.match(custom, /\+\s+recurrenceInterval: recurrence\.value === 'custom' \? customInterval\.value : null,/);
  assert.match(custom, /\+\s+recurrenceUnit: recurrence\.value === 'custom' \? customUnit\.value : null,/);
  assert.match(custom, /MeetingRecurrence::rrule\(/);
  assert.match(custom, /catch \(\\InvalidArgumentException \$e\) \{\n\+\s+return new DataResponse\(\['error' => 'start'\], Http::STATUS_BAD_REQUEST\);/);
  assert.match(custom, /type="number"\n\+\s+min="1"\n\+\s+max="99"/);
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNextcloudCalendar, parseEvent, buildEvent, UNSUPPORTED } from '../nextcloud/adapters/calendar-adapter.mjs';
import { startFakeNextcloud } from '../nextcloud/adapters/fake-nextcloud.mjs';
import { runCalendarConformance } from '../calendar/conformance.mjs';
import { CalendarError } from '../calendar/interface.mjs';

function setup(fake, extra = {}) {
  fake.addCalendar({ uri: 'podcast', name: 'Podcast schedule', groups: ['proj-podcast', 'org-admins'] });
  fake.addCalendar({ uri: 'other', name: 'Other', groups: ['proj-other'] });
  return createNextcloudCalendar({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password, ...extra });
}

for (const withInvites of [true, false]) {
  test(`nextcloud calendar adapter passes the calendar/v1 conformance suite (invites ${withInvites ? 'on' : 'off'})`, async (t) => {
    const servers = [];
    try {
      await runCalendarConformance(t, async () => {
        const fake = await startFakeNextcloud();
        servers.push(fake);
        const service = setup(fake, withInvites ? { organizerEmail: 'calendar@org.example' } : {});
        return {
          service,
          fixture: { calendarId: 'podcast', name: 'Podcast schedule', groups: ['proj-podcast', 'org-admins'], otherCalendarId: 'other', inviteLog: () => fake.invites },
        };
      });
    } finally {
      await Promise.all(servers.map((s) => s.close()));
    }
  });
}

test('updates keep properties the interface does not model, and refuse recurring events', async () => {
  const fake = await startFakeNextcloud();
  try {
    const s = setup(fake, { organizerEmail: 'calendar@org.example' });
    const cal = fake.state.calendars.get('podcast');
    cal.events.set('keep', 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:keep\r\nDTSTART:20270310T100000Z\r\nDTEND:20270310T110000Z\r\nSUMMARY:Has alarm\r\nX-CUSTOM:keepme\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
    cal.events.set('rec', 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:rec\r\nDTSTART:20270301T100000Z\r\nDTEND:20270301T110000Z\r\nRRULE:FREQ=WEEKLY\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
    await s.updateEvent('podcast', 'keep', { title: 'Renamed' });
    const raw = cal.events.get('keep');
    assert.match(raw, /X-CUSTOM:keepme/);
    assert.match(raw, /BEGIN:VALARM/);
    assert.match(raw, /SUMMARY:Renamed/);
    const rec = await s.getEvent('podcast', 'rec');
    assert.equal(rec.recurring, true);
    await assert.rejects(s.updateEvent('podcast', 'rec', { title: 'x' }), (e) => e.code === 'unsupported');
    await assert.rejects(s.deleteEvent('podcast', 'rec'), (e) => e.code === 'unsupported');
    assert.ok(cal.events.has('rec'));
    const inWindow = await s.listEvents('podcast', { from: '2027-06-01T00:00:00Z', to: '2027-06-08T00:00:00Z' });
    assert.deepEqual(inWindow.map((e) => e.id), ['rec'], 'recurring master is listed, not expanded');
  } finally {
    await fake.close();
  }
});

test('iCalendar parsing handles folding, escapes, TZID, durations and all-day', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u1', 'DTSTART;TZID=America/New_York:20270310T090000', 'DURATION:PT90M',
    'SUMMARY:Long\\, title with a very long line that must be folded by the writer because it is more than seventy', ' -five octets wide',
    'DESCRIPTION:a\\nb', 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:Who@Example.net', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const e = parseEvent(ics, 'c');
  assert.equal(e.start, '2027-03-10T14:00:00.000Z');
  assert.equal(e.end, '2027-03-10T15:30:00.000Z');
  assert.match(e.title, /^Long, title.*seventy-five octets wide$/);
  assert.equal(e.description, 'a\nb');
  assert.deepEqual(e.attendees, [{ email: 'who@example.net', status: 'accepted' }]);
  const day = parseEvent('BEGIN:VEVENT\r\nUID:d\r\nDTSTART;VALUE=DATE:20270312\r\nEND:VEVENT', 'c');
  assert.deepEqual([day.allDay, day.start, day.end], [true, '2027-03-12', '2027-03-13']);
  const built = buildEvent('x', { title: 'é'.repeat(80), description: 'a,b;c\nd', location: null, start: '2027-03-10T10:00:00.000Z', end: '2027-03-10T11:00:00.000Z', allDay: false, attendees: [] }, null);
  for (const l of built.split('\r\n')) assert.ok(Buffer.byteLength(l) <= 75, `folded line ${Buffer.byteLength(l)}`);
  assert.equal(parseEvent(built, 'c').title, 'é'.repeat(80));
  assert.equal(parseEvent(built, 'c').description, 'a,b;c\nd');
});

test('declared gap: no organizer means no invites', async () => {
  const fake = await startFakeNextcloud();
  try {
    const s = setup(fake);
    assert.equal((await s.capabilities()).unsupported.invites, UNSUPPORTED.invites);
    await assert.rejects(s.inviteAttendees('podcast', 'x', ['a@example.net']), (e) => e instanceof CalendarError && e.code === 'unsupported');
  } finally {
    await fake.close();
  }
});

import { schemaModule } from '../calendar/graphql.mjs';
import { checkSchemaModule } from './schema-module-helpers.mjs';

test('calendar schema module is well-formed and uses the declared grant', () => {
  checkSchemaModule(schemaModule, { grants: ['cap-nextcloud'], types: ['CalendarCalendar', 'CalendarEvent', 'CalendarAttendee'], prefix: 'Calendar' });
});

test('calendar resolvers hide calendars shared to other groups', async () => {
  const fake = await startFakeNextcloud();
  try {
    const provider = setup(fake, { organizerEmail: 'calendar@org.example' });
    const r = schemaModule.resolvers({ provider });
    const ctx = { viewer: { id: 'ann', groups: ['proj-podcast'], isAdmin: false } };
    assert.deepEqual((await r.Query.calendarCalendars(null, {}, ctx)).map((c) => c.id), ['podcast']);
    assert.equal(await r.Query.calendarCalendar(null, { id: 'other' }, ctx), null);
    await assert.rejects(r.Mutation.calendarCreateEvent(null, { calendarId: 'other', event: { title: 'x', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z' } }, ctx), { code: 'not_found' });
    const e = await r.Mutation.calendarCreateEvent(null, { calendarId: 'podcast', event: { title: 'x', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z' } }, ctx);
    assert.equal(r.CalendarEvent.id(e), `podcast|${e.id}`);
    const node = await schemaModule.nodes.CalendarEvent.load(r.CalendarEvent.id(e), { provider, ctx });
    assert.equal(node.title, 'x');
    assert.equal(await schemaModule.nodes.CalendarEvent.load(r.CalendarEvent.id(e), { provider, ctx: { viewer: { id: 'z', groups: [] } } }), null);
  } finally {
    await fake.close();
  }
});

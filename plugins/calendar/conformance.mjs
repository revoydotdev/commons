// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for calendar/v1.
 *
 *   await runCalendarConformance(test, async () => ({ service, fixture }));
 *
 * `makeProvider` must return a fresh provider seeded with:
 *   fixture = { calendarId, name, groups: [..], otherCalendarId,
 *               inviteLog?: () => [{ eventId, email }]   // what the server was asked to invite
 *             }
 * Both calendars start empty.
 */

import assert from 'node:assert/strict';
import { CalendarError, assertCalendarService } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof CalendarError || e?.name === 'CalendarError', `expected CalendarError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

const WINDOW = { from: '2027-03-01T00:00:00Z', to: '2027-04-01T00:00:00Z' };

export async function runCalendarConformance(t, makeProvider) {
  const fresh = async () => {
    const p = await makeProvider();
    assertCalendarService(p.service);
    return p;
  };
  const probe = await fresh();
  const caps = await probe.service.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;
  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });

  await sub('lists calendars with the groups they are shared to', async () => {
    const { service: s, fixture: f } = await fresh();
    const cal = (await s.listCalendars()).find((c) => c.id === f.calendarId);
    assert.ok(cal);
    assert.equal(cal.name, f.name);
    assert.deepEqual([...cal.groups].sort(), [...f.groups].sort());
    assert.equal((await s.getCalendar(f.calendarId)).id, f.calendarId);
    await rejects(s.getCalendar('no-such-calendar'), 'not_found');
    await rejects(s.listEvents('no-such-calendar', WINDOW), 'not_found');
  });

  await sub('creates a timed event and reads it back unchanged', async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, {
      title: 'Planning; call, "now"',
      description: 'line one\nline two',
      location: 'Room 4',
      start: '2027-03-10T15:00:00Z',
      end: '2027-03-10T16:30:00Z',
    });
    assert.equal(e.calendarId, f.calendarId);
    assert.equal(e.allDay, false);
    assert.equal(e.recurring, false);
    const got = await s.getEvent(f.calendarId, e.id);
    assert.deepEqual(got, e);
    assert.equal(got.title, 'Planning; call, "now"');
    assert.equal(got.description, 'line one\nline two');
    assert.equal(got.location, 'Room 4');
    assert.equal(got.start, '2027-03-10T15:00:00.000Z');
    assert.equal(got.end, '2027-03-10T16:30:00.000Z');
    await rejects(s.getEvent(f.otherCalendarId, e.id), 'not_found');
  });

  await sub('all-day events keep plain dates', async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, { title: 'Holiday', allDay: true, start: '2027-03-12', end: '2027-03-13' });
    assert.equal(e.allDay, true);
    assert.deepEqual([e.start, e.end], ['2027-03-12', '2027-03-13']);
    assert.deepEqual(await s.getEvent(f.calendarId, e.id), e);
  });

  await sub('lists overlapping events in start order', async () => {
    const { service: s, fixture: f } = await fresh();
    await s.createEvent(f.calendarId, { title: 'late', start: '2027-03-20T10:00:00Z', end: '2027-03-20T11:00:00Z' });
    await s.createEvent(f.calendarId, { title: 'early', start: '2027-03-05T10:00:00Z', end: '2027-03-05T11:00:00Z' });
    await s.createEvent(f.calendarId, { title: 'outside', start: '2027-05-05T10:00:00Z', end: '2027-05-05T11:00:00Z' });
    await s.createEvent(f.calendarId, { title: 'spans in', start: '2027-02-28T23:00:00Z', end: '2027-03-01T01:00:00Z' });
    await s.createEvent(f.otherCalendarId, { title: 'elsewhere', start: '2027-03-06T10:00:00Z', end: '2027-03-06T11:00:00Z' });
    const list = await s.listEvents(f.calendarId, WINDOW);
    assert.deepEqual(list.map((e) => e.title), ['spans in', 'early', 'late']);
    await rejects(s.listEvents(f.calendarId, { from: 'x', to: 'y' }), 'validation');
    await rejects(s.listEvents(f.calendarId, { from: WINDOW.to, to: WINDOW.from }), 'validation');
    await rejects(s.listEvents(f.calendarId, undefined), 'validation');
  });

  await sub('rejects invalid events and creates nothing', async () => {
    const { service: s, fixture: f } = await fresh();
    const ok = { title: 'T', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z' };
    for (const bad of [
      null, {}, { ...ok, title: '' }, { ...ok, start: 'soon' }, { ...ok, end: ok.start }, { ...ok, end: '2027-03-10T09:00:00Z' },
      { ...ok, attendees: ['nope'] }, { ...ok, allDay: true }, { title: 'T', allDay: true, start: '2027-02-30', end: '2027-03-01' },
      { ...ok, description: 5 }, { ...ok, title: 'x'.repeat(256) },
    ]) {
      await rejects(s.createEvent(f.calendarId, bad), 'validation');
    }
    assert.deepEqual(await s.listEvents(f.calendarId, WINDOW), []);
    await rejects(s.createEvent('no-such-calendar', ok), 'not_found');
  });

  await sub('update is a patch: absent keys untouched, null clears', async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, { title: 'A', description: 'd', location: 'l', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z', ...(caps.invites ? { attendees: ['x@example.net'] } : {}) });
    const u1 = await s.updateEvent(f.calendarId, e.id, { title: 'B' });
    assert.deepEqual({ ...u1, title: 'A' }, e);
    const u2 = await s.updateEvent(f.calendarId, e.id, { description: null, location: null });
    assert.equal(u2.description, null);
    assert.equal(u2.location, null);
    assert.equal(u2.title, 'B');
    assert.deepEqual(u2.attendees.map((a) => a.email), caps.invites ? ['x@example.net'] : []);
    const u3 = await s.updateEvent(f.calendarId, e.id, { start: '2027-03-11T10:00:00Z', end: '2027-03-11T12:00:00Z' });
    assert.equal(u3.start, '2027-03-11T10:00:00.000Z');
    assert.deepEqual(await s.getEvent(f.calendarId, e.id), u3);
    await rejects(s.updateEvent(f.calendarId, e.id, { end: '2027-03-11T09:00:00Z' }), 'validation');
    await rejects(s.updateEvent(f.calendarId, e.id, { title: '' }), 'validation');
    await rejects(s.updateEvent(f.calendarId, e.id, { attendees: [] }), 'validation');
    await rejects(s.updateEvent(f.calendarId, 'no-such-event', { title: 'x' }), 'not_found');
    assert.equal((await s.getEvent(f.calendarId, e.id)).title, 'B', 'refused updates changed nothing');
  });

  await sub('deletes an event', async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, { title: 'Gone', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z' });
    await s.deleteEvent(f.calendarId, e.id);
    await rejects(s.getEvent(f.calendarId, e.id), 'not_found');
    await rejects(s.deleteEvent(f.calendarId, e.id), 'not_found');
  });

  await sub('invites attendees idempotently and keeps existing statuses', needs('invites'), async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, { title: 'Meet', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z', attendees: ['a@example.net'] });
    const inv = await s.inviteAttendees(f.calendarId, e.id, ['B@Example.net', 'a@example.net']);
    assert.deepEqual(inv.attendees.map((x) => x.email).sort(), ['a@example.net', 'b@example.net']);
    assert.ok(inv.attendees.every((x) => x.status === 'needs-action'));
    const again = await s.inviteAttendees(f.calendarId, e.id, ['b@example.net']);
    assert.equal(again.attendees.length, 2);
    await rejects(s.inviteAttendees(f.calendarId, e.id, ['not-an-email']), 'validation');
    await rejects(s.inviteAttendees(f.calendarId, e.id, []), 'validation');
    await rejects(s.inviteAttendees(f.calendarId, 'no-such-event', ['c@example.net']), 'not_found');
    if (f.inviteLog) assert.ok(f.inviteLog().some((x) => x.email === 'b@example.net'), 'server was asked to invite');
  });

  await sub('invites are refused, not faked, when unsupported', caps.invites ? { skip: 'provider supports invites' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    const e = await s.createEvent(f.calendarId, { title: 'Meet', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z' });
    await rejects(s.inviteAttendees(f.calendarId, e.id, ['b@example.net']), 'unsupported');
    await assert.rejects(s.createEvent(f.calendarId, { title: 'M', start: '2027-03-10T10:00:00Z', end: '2027-03-10T11:00:00Z', attendees: ['b@example.net'] }), (x) => x.code === 'unsupported');
  });
}

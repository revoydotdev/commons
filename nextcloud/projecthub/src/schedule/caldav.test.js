import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ request: null }))

vi.mock('@nextcloud/axios', () => ({
  default: {
    request: (...args) => h.request(...args),
  },
}))

import { parseEvents, buildIcs, updateIcs, calendarEditUrl, listEvents, saveEvent, deleteEvent, EventConflictError, attendeeLine } from './caldav.js'

const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"'
const CAL = '/remote.php/dav/calendars/bob/team-cal_shared_by_alice/'

function escXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function response(href, etag, ics) {
  return (
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
    `<d:getetag>${etag}</d:getetag>` +
    `<c:calendar-data>${escXml(ics)}</c:calendar-data>` +
    '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  )
}

function multistatus(...responses) {
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus ${NS}>${responses.join('')}</d:multistatus>`
}

function ics(...lines) {
  return lines.join('\r\n') + '\r\n'
}

beforeEach(() => {
  h.request = vi.fn()
})

describe('parseEvents', () => {
  it('parses a timed UTC event', () => {
    const xml = multistatus(
      response(
        `${CAL}abc-1.ics`,
        '"e1"',
        ics(
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:abc-1',
          'DTSTART:20261105T140000Z',
          'DTEND:20261105T150000Z',
          'SUMMARY:Standup',
          'LOCATION:Room 4',
          'END:VEVENT',
          'END:VCALENDAR',
        ),
      ),
    )
    const [ev] = parseEvents(xml)
    expect(ev.href).toBe(`${CAL}abc-1.ics`)
    expect(ev.etag).toBe('"e1"')
    expect(ev.uid).toBe('abc-1')
    expect(ev.title).toBe('Standup')
    expect(ev.location).toBe('Room 4')
    expect(ev.start.toISOString()).toBe('2026-11-05T14:00:00.000Z')
    expect(ev.end.toISOString()).toBe('2026-11-05T15:00:00.000Z')
    expect(ev.allDay).toBe(false)
    expect(ev.recurring).toBe(false)
    expect(ev.rrule).toBeNull()
    expect(ev.raw).toContain('UID:abc-1')
  })

  it('parses an all-day event with an exclusive DTEND', () => {
    const xml = multistatus(
      response(
        `${CAL}day.ics`,
        '"e2"',
        ics(
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'UID:day-1',
          'DTSTART;VALUE=DATE:20261110',
          'DTEND;VALUE=DATE:20261112',
          'SUMMARY:Offsite',
          'END:VEVENT',
          'END:VCALENDAR',
        ),
      ),
    )
    const [ev] = parseEvents(xml)
    expect(ev.allDay).toBe(true)
    expect(ev.start.getTime()).toBe(new Date(2026, 10, 10).getTime())
    expect(ev.end.getTime()).toBe(new Date(2026, 10, 12).getTime())
    expect(ev.title).toBe('Offsite')
  })

  it('unfolds lines and unescapes text values', () => {
    const xml = multistatus(
      response(
        `${CAL}folded.ics`,
        '"e3"',
        ics(
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'UID:fold-1',
          'DTSTART:20261105T140000Z',
          'DTEND:20261105T150000Z',
          'SUMMARY:Review\\, planning\\; now',
          'DESCRIPTION:First line\\nSecond\\, with comma\\; semi\\\\ backslash and a long text that conti',
          ' nues here',
          'END:VEVENT',
          'END:VCALENDAR',
        ),
      ),
    )
    const [ev] = parseEvents(xml)
    expect(ev.title).toBe('Review, planning; now')
    expect(ev.description).toBe('First line\nSecond, with comma; semi\\ backslash and a long text that continues here')
  })

  it('marks an expanded instance (RECURRENCE-ID) as recurring and skips VTODO', () => {
    const xml = multistatus(
      response(
        `${CAL}weekly.ics`,
        '"e4"',
        ics(
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'UID:weekly-1',
          'RECURRENCE-ID:20261105T140000Z',
          'DTSTART:20261105T140000Z',
          'DTEND:20261105T143000Z',
          'SUMMARY:Weekly sync',
          'END:VEVENT',
          'BEGIN:VTODO',
          'UID:todo-1',
          'DTSTART:20261105T140000Z',
          'SUMMARY:Not an event',
          'END:VTODO',
          'END:VCALENDAR',
        ),
      ),
    )
    const events = parseEvents(xml)
    expect(events).toHaveLength(1)
    expect(events[0].recurring).toBe(true)
    expect(events[0].title).toBe('Weekly sync')
  })

  it('round-trips buildIcs for a timed event', () => {
    const original = {
      href: null,
      etag: null,
      uid: 'rt-1',
      title: 'Plan; review, now',
      description: 'line1\nline2',
      location: 'Room A',
      start: new Date(Date.UTC(2026, 10, 5, 14)),
      end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false,
      recurring: false,
      rrule: null,
      raw: null,
    }
    const text = buildIcs(original)
    expect(text).toContain('\r\n')
    expect(text).toContain('DTSTART:20261105T140000Z')
    expect(text).toContain('PRODID:-//Commons ProjectHub//EN')
    const [ev] = parseEvents(multistatus(response(`${CAL}rt-1.ics`, '"x"', text)))
    expect(ev.uid).toBe('rt-1')
    expect(ev.title).toBe(original.title)
    expect(ev.description).toBe(original.description)
    expect(ev.location).toBe(original.location)
    expect(ev.start.getTime()).toBe(original.start.getTime())
    expect(ev.end.getTime()).toBe(original.end.getTime())
  })

  it('round-trips buildIcs for an all-day event', () => {
    const text = buildIcs({
      uid: 'rt-2',
      title: 'Holiday',
      description: '',
      location: '',
      start: new Date(2026, 10, 10),
      end: new Date(2026, 10, 12),
      allDay: true,
      recurring: false,
      rrule: null,
    })
    expect(text).toContain('DTSTART;VALUE=DATE:20261110')
    expect(text).toContain('DTEND;VALUE=DATE:20261112')
    const [ev] = parseEvents(multistatus(response(`${CAL}rt-2.ics`, '"y"', text)))
    expect(ev.allDay).toBe(true)
    expect(ev.start.getTime()).toBe(new Date(2026, 10, 10).getTime())
    expect(ev.end.getTime()).toBe(new Date(2026, 10, 12).getTime())
  })
})

describe('updateIcs', () => {
  it('changes event fields and preserves RRULE and VALARM', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:rec-1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20261001T090000Z',
      'DTEND:20261001T093000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=MO',
      'SUMMARY:Old title',
      'DESCRIPTION:Old desc',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Reminder',
      'TRIGGER:-PT10M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    )
    const out = updateIcs(raw, {
      uid: 'rec-1',
      title: 'New title',
      description: 'New desc',
      location: 'Hall',
      start: new Date(Date.UTC(2026, 9, 6, 10)),
      end: new Date(Date.UTC(2026, 9, 6, 10, 30)),
      allDay: false,
    })
    expect(out.endsWith('\r\n')).toBe(true)
    expect(out).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO')
    expect(out).toContain('BEGIN:VALARM')
    expect(out).toContain('TRIGGER:-PT10M')
    expect(out).toContain('DESCRIPTION:Reminder')
    expect(out).toContain('UID:rec-1')
    expect(out).toContain('SUMMARY:New title')
    expect(out).toContain('DESCRIPTION:New desc')
    expect(out).toContain('LOCATION:Hall')
    expect(out).toContain('DTSTART:20261006T100000Z')
    expect(out).not.toContain('Old title')
    expect(out).not.toContain('DTSTART:20261001T090000Z')
    expect(out.split('DESCRIPTION:').length - 1).toBe(2)
  })
})

describe('listEvents', () => {
  it('sends a REPORT with expand, time-range and Depth 1', async () => {
    h.request.mockResolvedValue({
      status: 207,
      data: multistatus(
        response(
          `${CAL}abc-1.ics`,
          '"e1"',
          ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:abc-1', 'DTSTART:20261105T140000Z', 'END:VEVENT', 'END:VCALENDAR'),
        ),
      ),
    })
    const events = await listEvents(CAL, new Date(Date.UTC(2026, 9, 1)), new Date(Date.UTC(2026, 10, 1)))
    expect(events).toHaveLength(1)
    expect(h.request).toHaveBeenCalledTimes(1)
    const cfg = h.request.mock.calls[0][0]
    expect(cfg.method).toBe('REPORT')
    expect(cfg.url).toBe(CAL)
    expect(cfg.headers.Depth).toBe('1')
    expect(cfg.headers['Content-Type']).toBe('application/xml')
    expect(cfg.data).toContain('<c:expand start="20261001T000000Z" end="20261101T000000Z"/>')
    expect(cfg.data).toContain('<c:time-range start="20261001T000000Z" end="20261101T000000Z"/>')
    expect(cfg.data).toContain('<d:getetag/>')
    expect(cfg.data).toContain('<c:calendar-data>')
    expect(cfg.signal).toBeUndefined()
  })

  it('forwards an AbortSignal to the request', async () => {
    h.request.mockResolvedValue({ status: 207, data: multistatus() })
    const ctl = new AbortController()
    await listEvents(CAL, new Date(Date.UTC(2026, 9, 1)), new Date(Date.UTC(2026, 10, 1)), { signal: ctl.signal })
    expect(h.request.mock.calls[0][0].signal).toBe(ctl.signal)
  })
})

describe('saveEvent', () => {
  it('creates with PUT to calendarHref + uid + .ics and If-None-Match: *', async () => {
    h.request.mockResolvedValue({ status: 201, headers: { etag: '"new"' }, data: '' })
    const saved = await saveEvent(CAL, {
      href: null,
      etag: null,
      uid: '',
      title: 'Demo',
      description: '',
      location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)),
      end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false,
      recurring: false,
      rrule: null,
      raw: null,
    })
    expect(saved.uid).toBeTruthy()
    const url = `${CAL}${saved.uid}.ics`
    const cfg = h.request.mock.calls[0][0]
    expect(cfg.method).toBe('PUT')
    expect(cfg.url).toBe(url)
    expect(cfg.headers['If-None-Match']).toBe('*')
    expect(cfg.data).toContain('SUMMARY:Demo')
    expect(saved.href).toBe(url)
    expect(saved.etag).toBe('"new"')
  })

  it('updates from a fresh GET of the stored object, never the expanded raw it was listed with', async () => {
    const stored = ics(
      'BEGIN:VCALENDAR',
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:u-9',
      'DTSTART;TZID=America/New_York:20261105T090000',
      'DTEND;TZID=America/New_York:20261105T100000',
      'SUMMARY:Before',
      'X-NC-TALK:abc',
      'END:VEVENT',
      'END:VCALENDAR',
    )
    // What a <c:expand> REPORT returns: UTC, no VTIMEZONE, no X- line.
    const expanded = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u-9', 'DTSTART:20261105T140000Z', 'DTEND:20261105T150000Z', 'SUMMARY:Before', 'END:VEVENT', 'END:VCALENDAR')
    h.request
      .mockResolvedValueOnce({ status: 200, headers: { etag: '"e1"' }, data: stored })
      .mockResolvedValueOnce({ status: 204, headers: { etag: '"e2"' }, data: '' })
    const saved = await saveEvent(CAL, {
      href: `${CAL}u-9.ics`,
      etag: '"e1"',
      uid: 'u-9',
      title: 'After',
      description: '',
      location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)),
      end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false,
      recurring: false,
      rrule: null,
      raw: expanded,
    })
    expect(h.request).toHaveBeenCalledTimes(2)
    expect(h.request.mock.calls[0][0]).toMatchObject({ method: 'GET', url: `${CAL}u-9.ics` })
    const cfg = h.request.mock.calls[1][0]
    expect(cfg.method).toBe('PUT')
    expect(cfg.url).toBe(`${CAL}u-9.ics`)
    expect(cfg.headers['If-Match']).toBe('"e1"')
    expect(cfg.data).toContain('SUMMARY:After')
    expect(cfg.data).toContain('BEGIN:VTIMEZONE')
    expect(cfg.data).toContain('X-NC-TALK:abc')
    expect(cfg.data).toContain('DTSTART;TZID=America/New_York:20261105T090000')
    expect(cfg.data).not.toContain('20261105T140000Z')
    expect(saved.etag).toBe('"e2"')
    expect(saved.raw).toBe(cfg.data)
  })

  it('refuses to save over a newer version (etag changed since listing) without a PUT', async () => {
    const raw = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:c-1', 'DTSTART:20261105T140000Z', 'SUMMARY:Theirs', 'END:VEVENT', 'END:VCALENDAR')
    h.request.mockResolvedValueOnce({ status: 200, headers: { etag: '"new"' }, data: raw })
    const err = await saveEvent(CAL, {
      href: `${CAL}c-1.ics`, etag: '"old"', uid: 'c-1', title: 'Mine', description: '', location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)), end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false, recurring: false, rrule: null, raw: null,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(EventConflictError)
    expect(err.conflict).toBe(true)
    expect(h.request).toHaveBeenCalledTimes(1)
  })

  it('turns a 412 on PUT into EventConflictError', async () => {
    const raw = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:c-2', 'DTSTART:20261105T140000Z', 'SUMMARY:Old', 'END:VEVENT', 'END:VCALENDAR')
    h.request
      .mockResolvedValueOnce({ status: 200, headers: { etag: '"a"' }, data: raw })
      .mockRejectedValueOnce(Object.assign(new Error('Precondition Failed'), { response: { status: 412 } }))
    const err = await saveEvent(CAL, {
      href: `${CAL}c-2.ics`, etag: '"a"', uid: 'c-2', title: 'New', description: '', location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)), end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false, recurring: false, rrule: null, raw: null,
    }).catch((e) => e)
    expect(err.conflict).toBe(true)
    expect(h.request.mock.calls[1][0].headers['If-Match']).toBe('"a"')
  })

  it('writes attendee changes and returns the saved attendees', async () => {
    const raw = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:i-1', 'DTSTART:20261105T140000Z', 'DTEND:20261105T150000Z', 'SUMMARY:Call', 'END:VEVENT', 'END:VCALENDAR')
    h.request
      .mockResolvedValueOnce({ status: 200, headers: { etag: '"i1"' }, data: raw })
      .mockResolvedValueOnce({ status: 204, headers: { etag: '"i2"' }, data: '' })
    const saved = await saveEvent(CAL, {
      href: `${CAL}i-1.ics`, etag: '"i1"', uid: 'i-1', title: 'Call', description: '', location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)), end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false, recurring: false, rrule: null, raw: null,
      attendeeChanges: { add: [{ email: 'ana@example.org', name: 'Ana' }], remove: [], organizer: { email: 'kim@example.org', name: 'Kim' } },
    })
    const put = h.request.mock.calls[1][0].data.replace(/\r\n[ \t]/g, '')
    expect(put).toContain('ORGANIZER;CN=Kim:mailto:kim@example.org')
    expect(put).toContain('ATTENDEE;CN=Ana;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:ana@example.org')
    expect(saved.attendeeChanges).toBeUndefined()
    expect(saved.organizer).toEqual({ email: 'kim@example.org', name: 'Kim' })
    expect(saved.attendees.map((a) => a.email)).toEqual(['ana@example.org'])
  })

  it('GETs the raw body first when event.raw is missing', async () => {
    const raw = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:g-1', 'DTSTART:20261105T140000Z', 'SUMMARY:Old', 'END:VEVENT', 'END:VCALENDAR')
    h.request
      .mockResolvedValueOnce({ status: 200, headers: { etag: '"g1"' }, data: raw })
      .mockResolvedValueOnce({ status: 204, headers: {}, data: '' })
    await saveEvent(CAL, {
      href: `${CAL}g-1.ics`,
      etag: '"g1"',
      uid: 'g-1',
      title: 'New',
      description: '',
      location: '',
      start: new Date(Date.UTC(2026, 10, 5, 14)),
      end: new Date(Date.UTC(2026, 10, 5, 15)),
      allDay: false,
      recurring: false,
      rrule: null,
      raw: null,
    })
    expect(h.request.mock.calls[0][0].method).toBe('GET')
    expect(h.request.mock.calls[1][0].method).toBe('PUT')
    expect(h.request.mock.calls[1][0].headers['If-Match']).toBe('"g1"')
    expect(h.request.mock.calls[1][0].data).toContain('SUMMARY:New')
  })
})

describe('deleteEvent', () => {
  it('sends DELETE with If-Match when an etag is given', async () => {
    h.request.mockResolvedValue({ status: 204, data: '' })
    await deleteEvent(`${CAL}abc-1.ics`, '"e1"')
    expect(h.request).toHaveBeenCalledWith({
      method: 'DELETE',
      url: `${CAL}abc-1.ics`,
      headers: { 'If-Match': '"e1"' },
    })
  })

  it('sends DELETE without If-Match when no etag is given', async () => {
    h.request.mockResolvedValue({ status: 204, data: '' })
    await deleteEvent(`${CAL}abc-1.ics`)
    expect(h.request).toHaveBeenCalledWith({ method: 'DELETE', url: `${CAL}abc-1.ics`, headers: {} })
  })
})

describe('updateIcs TZID', () => {
  const raw = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x',
    'BEGIN:VTIMEZONE', 'TZID:America/New_York', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:z1', 'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=America/New_York:20261001T090000',
    'DTEND;TZID=America/New_York:20261001T100000',
    'SUMMARY:Old', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')

  it('keeps the original zone on a timed edit (09:00 EDT = 13:00Z)', () => {
    const out = updateIcs(raw, {
      title: 'New', allDay: false,
      start: new Date(Date.UTC(2026, 9, 2, 13)), end: new Date(Date.UTC(2026, 9, 2, 14)),
    })
    expect(out).toContain('DTSTART;TZID=America/New_York:20261002T090000')
    expect(out).toContain('DTEND;TZID=America/New_York:20261002T100000')
    expect(out).not.toMatch(/DTSTART:\d/)
    expect(out).toContain('BEGIN:VTIMEZONE')
  })

  it('uses a date value for all-day edits', () => {
    const out = updateIcs(raw, { title: 'N', allDay: true, start: new Date(2026, 9, 2), end: new Date(2026, 9, 3) })
    expect(out).toContain('DTSTART;VALUE=DATE:20261002')
    expect(out).not.toContain('TZID=America/New_York:2026')
  })

  it('still writes UTC when the original had no zone', () => {
    const utc = raw.replace(/;TZID=America\/New_York:/g, ':').replace(/(\d{8}T\d{6})\r/g, '$1Z\r')
    const out = updateIcs(utc, { title: 'N', allDay: false, start: new Date(Date.UTC(2026, 9, 2, 13)), end: new Date(Date.UTC(2026, 9, 2, 14)) })
    expect(out).toContain('DTSTART:20261002T130000Z')
  })
})

describe('calendarEditUrl', () => {
  it('encodes the DAV path and the occurrence start', () => {
    const u = calendarEditUrl({ href: '/remote.php/dav/calendars/alice/demo-project-schedule/kickoff.ics', start: new Date(1792854000 * 1000) }, '/apps/calendar')
    expect(u).toBe('/apps/calendar/dayGridMonth/now/edit/sidebar/L3JlbW90ZS5waHAvZGF2L2NhbGVuZGFycy9hbGljZS9kZW1vLXByb2plY3Qtc2NoZWR1bGUva2lja29mZi5pY3M=/1792854000')
  })
})

describe('buildIcs for a repeating event', () => {
  it('writes DTSTART/DTEND in the creator\'s zone so repeats keep their local time', () => {
    const raw = buildIcs({
      uid: 'r1',
      title: 'Weekly sync',
      start: new Date(Date.UTC(2026, 10, 2, 14, 0)),
      end: new Date(Date.UTC(2026, 10, 2, 15, 0)),
      allDay: false,
      rrule: 'FREQ=WEEKLY',
      timezone: 'America/New_York',
    })
    expect(raw).toContain('DTSTART;TZID=America/New_York:20261102T090000')
    expect(raw).toContain('DTEND;TZID=America/New_York:20261102T100000')
    expect(raw).toContain('RRULE:FREQ=WEEKLY')
  })

  it('keeps a one-off event in UTC', () => {
    const raw = buildIcs({ uid: 'o1', title: 'Once', start: new Date(Date.UTC(2026, 10, 2, 14, 0)), end: new Date(Date.UTC(2026, 10, 2, 15, 0)), timezone: 'America/New_York' })
    expect(raw).toContain('DTSTART:20261102T140000Z')
  })
})

describe('attendees', () => {
  // A Talk-created meeting, as Nextcloud stores it (folded ATTENDEE lines, SCHEDULE-STATUS, VALARM).
  const TALK = ics(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nextcloud Talk//EN',
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'DTSTART:19701101T020000',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:talk-1',
    'DTSTAMP:20261201T120000Z',
    'SEQUENCE:2',
    'DTSTART;TZID=America/New_York:20261210T090000',
    'DTEND;TZID=America/New_York:20261210T100000',
    'SUMMARY:Board meeting',
    'ORGANIZER;CN=Carol Example:mailto:carol@example.org',
    'ATTENDEE;CN="Rivera, Ana";CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTST',
    ' AT=ACCEPTED;RSVP=TRUE;SCHEDULE-STATUS=1.1:mailto:Ana@Example.org',
    'ATTENDEE;CN=Bea;PARTSTAT=DECLINED:mailto:bea@example.org',
    'ATTENDEE;CN=Cyd;PARTSTAT=TENTATIVE:MAILTO:cyd@example.org',
    'ATTENDEE;CN=Dee:mailto:dee@example.org',
    'X-NC-TALK-ROOM:abc123',
    'BEGIN:VALARM',
    'ACTION:EMAIL',
    'ATTENDEE:mailto:alarm@example.org',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  )
  const fields = {
    title: 'Board meeting',
    description: '',
    location: '',
    start: new Date(Date.UTC(2026, 11, 10, 14)),
    end: new Date(Date.UTC(2026, 11, 10, 15)),
    allDay: false,
  }
  const unfold = (text) => text.replace(/\r\n[ \t]/g, '')
  const physical = (text) => text.split('\r\n').filter(Boolean)

  it('parses ORGANIZER and the event\'s own ATTENDEEs (not a VALARM\'s) with participation status', () => {
    const [e] = parseEvents(multistatus(response(`${CAL}talk-1.ics`, '"t"', TALK)))
    expect(e.organizer).toEqual({ email: 'carol@example.org', name: 'Carol Example' })
    expect(e.attendees).toEqual([
      { email: 'ana@example.org', name: 'Rivera, Ana', partstat: 'ACCEPTED', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
      { email: 'bea@example.org', name: 'Bea', partstat: 'DECLINED', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
      { email: 'cyd@example.org', name: 'Cyd', partstat: 'TENTATIVE', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
      { email: 'dee@example.org', name: 'Dee', partstat: 'NEEDS-ACTION', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
    ])
  })

  it('an event without attendees has organizer null and an empty list', () => {
    const [e] = parseEvents(multistatus(response('/x.ics', '"1"', ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'DTSTART:20261105T140000Z', 'END:VEVENT', 'END:VCALENDAR'))))
    expect(e.organizer).toBeNull()
    expect(e.attendees).toEqual([])
  })

  it('adds and removes attendees, leaving the others\' lines and PARTSTAT untouched', () => {
    const out = updateIcs(TALK, {
      ...fields,
      attendeeChanges: { add: [{ email: 'eve@example.org', name: 'Eve' }], remove: ['BEA@example.org'], organizer: { email: 'x@example.org', name: 'X' } },
    })
    const lines = physical(out)
    // Untouched, byte for byte (including the folded line).
    expect(lines).toContain('ATTENDEE;CN="Rivera, Ana";CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTST')
    expect(lines).toContain(' AT=ACCEPTED;RSVP=TRUE;SCHEDULE-STATUS=1.1:mailto:Ana@Example.org')
    expect(lines).toContain('ATTENDEE;CN=Cyd;PARTSTAT=TENTATIVE:MAILTO:cyd@example.org')
    expect(lines).toContain('ATTENDEE;CN=Dee:mailto:dee@example.org')
    expect(out).not.toContain('bea@example.org')
    expect(unfold(out).split('\r\n')).toContain('ATTENDEE;CN=Eve;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:eve@example.org')
    // ORGANIZER exists: never a second one.
    expect(out.match(/^ORGANIZER/gm)).toHaveLength(1)
    expect(out).toContain('ORGANIZER;CN=Carol Example:mailto:carol@example.org')
    // Every other line survives: zone, alarm (with its own ATTENDEE), X- prop, PRODID.
    for (const l of ['BEGIN:VTIMEZONE', 'TZOFFSETTO:-0500', 'BEGIN:VALARM', 'ATTENDEE:mailto:alarm@example.org', 'TRIGGER:-PT15M', 'X-NC-TALK-ROOM:abc123', 'PRODID:-//Nextcloud Talk//EN']) {
      expect(lines).toContain(l)
    }
    expect(out).toContain('DTSTART;TZID=America/New_York:20261210T090000')
    const [e] = parseEvents(multistatus(response('/t.ics', '"1"', out)))
    expect(e.attendees.map((a) => [a.email, a.partstat])).toEqual([
      ['ana@example.org', 'ACCEPTED'],
      ['cyd@example.org', 'TENTATIVE'],
      ['dee@example.org', 'NEEDS-ACTION'],
      ['eve@example.org', 'NEEDS-ACTION'],
    ])
  })

  it('does not duplicate someone already invited (any case)', () => {
    const out = updateIcs(TALK, { ...fields, attendeeChanges: { add: [{ email: 'DEE@example.org', name: 'Dee' }], remove: [], organizer: null } })
    expect(unfold(out).match(/dee@example\.org/gi)).toHaveLength(1)
  })

  it('bumps SEQUENCE and renews DTSTAMP when the attendee list changes', () => {
    const out = updateIcs(TALK, { ...fields, attendeeChanges: { add: [{ email: 'eve@example.org', name: 'Eve' }], remove: [], organizer: null } })
    expect(out).toContain('SEQUENCE:3')
    expect(out).not.toContain('SEQUENCE:2')
    expect(out).not.toContain('DTSTAMP:20261201T120000Z')
    expect(out.match(/^DTSTAMP:/gm)).toHaveLength(1)
  })

  it('leaves SEQUENCE and DTSTAMP alone on a plain edit', () => {
    const out = updateIcs(TALK, { ...fields, title: 'Renamed' })
    expect(out).toContain('SEQUENCE:2')
    expect(out).toContain('DTSTAMP:20261201T120000Z')
    expect(out).toContain('SUMMARY:Renamed')
  })

  it('adds ORGANIZER only when the event has none and someone is invited', () => {
    const plain = ics('BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:p-1', 'DTSTAMP:20261101T000000Z', 'DTSTART:20261105T140000Z', 'DTEND:20261105T150000Z', 'SUMMARY:Call', 'END:VEVENT', 'END:VCALENDAR')
    const me = { email: 'kim@example.org', name: 'Kim Lee' }
    const added = updateIcs(plain, { ...fields, attendeeChanges: { add: [{ email: 'ana@example.org', name: 'Ana' }], remove: [], organizer: me } })
    expect(physical(added)).toContain('ORGANIZER;CN=Kim Lee:mailto:kim@example.org')
    expect(physical(added)).toContain('SEQUENCE:1')
    const none = updateIcs(plain, { ...fields, attendeeChanges: { add: [], remove: [], organizer: me } })
    expect(none).not.toContain('ORGANIZER')
    expect(none).not.toContain('SEQUENCE')
    expect(() => updateIcs(plain, { ...fields, attendeeChanges: { add: [{ email: 'ana@example.org', name: 'Ana' }], remove: [], organizer: null } }))
      .toThrow(/ORGANIZER/)
  })

  it('folds long CN/mailto lines at 75 octets and escapes the name', () => {
    const long = { email: `${'very.long.address.'.repeat(4)}person@members.example.org`, name: 'Dr. Ana-María Rivera, de la Cruz; "Chair" of the Board' }
    const out = updateIcs(TALK, { ...fields, attendeeChanges: { add: [long], remove: [], organizer: null } })
    const enc = new TextEncoder()
    for (const l of physical(out)) expect(enc.encode(l).length).toBeLessThanOrEqual(75)
    const line = unfold(out).split('\r\n').find((l) => l.includes(long.email))
    expect(line).toBe(`ATTENDEE;CN="Dr. Ana-María Rivera, de la Cruz; Chair of the Board";CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${long.email}`)
    const [e] = parseEvents(multistatus(response('/t.ics', '"1"', out)))
    expect(e.attendees.at(-1)).toMatchObject({ email: long.email, name: 'Dr. Ana-María Rivera, de la Cruz; Chair of the Board' })
  })

  it('attendeeLine strips line breaks and rejects a non-address', () => {
    expect(attendeeLine({ email: 'a@b.org', name: 'Ana\r\nBCC' })).toBe('ATTENDEE;CN=Ana BCC;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:a@b.org')
    expect(attendeeLine({ email: 'a@b.org', name: '' })).toBe('ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:a@b.org')
    expect(() => attendeeLine({ email: 'nobody', name: 'X' })).toThrow()
  })
})

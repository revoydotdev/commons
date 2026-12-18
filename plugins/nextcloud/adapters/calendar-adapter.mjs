// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * calendar/v1 over Nextcloud CalDAV.
 *
 *   const calendar = createNextcloudCalendar({ baseUrl, user, password, fetch,
 *     organizerEmail: 'calendar@org.example' });
 *
 * `user` owns (or has been shared) the group calendars; `calendar.groups` is
 * read from the calendar's CalDAV share list (`oc:invite`, group principals).
 * Calendar ids are the CalDAV calendar URIs; event ids are the iCalendar UIDs.
 *
 * Invites: Nextcloud's scheduling plugin sends invitation mail when an event
 * with ATTENDEE lines is saved by the calendar's owner and carries an
 * ORGANIZER. `organizerEmail` is that organizer; without it `invites` is
 * false and adding attendees is refused.
 *
 * Declared gaps, refused rather than faked:
 *  - recurring events are read as their master (`recurring: true`), not
 *    expanded, and update/delete of one is refused so the RRULE is never lost.
 *  - events with a TZID this runtime cannot resolve are returned as floating
 *    local times (no trailing Z).
 *
 * Unverified against a live Nextcloud (tested against a fake): the exact
 * `oc:invite` share markup, scheduling mail being triggered, and
 * calendar-query time-range filtering (this adapter filters again client side).
 */

import { randomUUID } from 'node:crypto';
import {
  CalendarError, normalizeEmail, normalizeEventInput, normalizeEventPatch, normalizeRange,
} from '../../calendar/interface.mjs';
import { createNcClient, xmlBlocks, xmlText, xmlEscape } from './client.mjs';

export const UNSUPPORTED = Object.freeze({
  invites: 'no organizerEmail is configured, so Nextcloud scheduling would not send invitations',
});

const STATUS_IN = { 'NEEDS-ACTION': 'needs-action', ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' };
const STATUS_OUT = Object.fromEntries(Object.entries(STATUS_IN).map(([k, v]) => [v, k]));

// ---- iCalendar -----------------------------------------------------------

export function unfold(ics) {
  return ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).filter((l) => l !== '');
}
const unescapeText = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
const escapeText = (v) => v.replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
export function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = ch;
    } else cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

function parseLine(line) {
  const colon = (() => {
    let q = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      else if (line[i] === ':' && !q) return i;
    }
    return -1;
  })();
  if (colon < 0) return null;
  const [name, ...ps] = line.slice(0, colon).split(';');
  const params = {};
  for (const p of ps) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

function zonedToUtcMs(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const at = (ms) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  const off1 = at(guess);
  return guess - at(guess - off1);
}

function parseWhen(prop) {
  if (!prop) return null;
  const v = prop.value;
  if (prop.params.VALUE === 'DATE' || /^\d{8}$/.test(v)) return { allDay: true, value: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m.map((x, i) => (i && i < 7 ? Number(x) : x));
  if (z === 'Z') return { allDay: false, value: new Date(Date.UTC(y, mo - 1, d, h, mi, s)).toISOString() };
  if (prop.params.TZID) {
    try {
      return { allDay: false, value: new Date(zonedToUtcMs(y, mo, d, h, mi, s, prop.params.TZID)).toISOString() };
    } catch {
      /* unknown zone name: fall through to floating */
    }
  }
  return { allDay: false, value: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` };
}

const addDay = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function parseEvent(ics, calendarId) {
  const lines = unfold(ics);
  const begin = lines.indexOf('BEGIN:VEVENT');
  if (begin < 0) return null;
  const props = [];
  let depth = 0;
  for (const l of lines.slice(begin + 1)) {
    if (/^BEGIN:/i.test(l)) depth++;
    else if (/^END:/i.test(l)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      const p = parseLine(l);
      if (p) props.push(p);
    }
  }
  const get = (n) => props.find((p) => p.name === n);
  const uid = get('UID')?.value;
  const start = parseWhen(get('DTSTART'));
  if (!uid || !start) return null;
  let end = parseWhen(get('DTEND'));
  if (!end) {
    const dur = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(get('DURATION')?.value ?? '');
    const ms = dur ? (((Number(dur[1] ?? 0) * 7 + Number(dur[2] ?? 0)) * 24 + Number(dur[3] ?? 0)) * 60 + Number(dur[4] ?? 0)) * 60_000 + Number(dur[5] ?? 0) * 1000 : 0;
    end = start.allDay ? { allDay: true, value: addDay(start.value, ms ? Math.max(1, Math.round(ms / 86_400_000)) : 1) } : { allDay: false, value: ms ? new Date(Date.parse(start.value) + ms).toISOString() : start.value };
  }
  const attendees = props
    .filter((p) => p.name === 'ATTENDEE')
    .map((p) => ({ email: p.value.replace(/^mailto:/i, '').toLowerCase(), status: STATUS_IN[(p.params.PARTSTAT ?? 'NEEDS-ACTION').toUpperCase()] ?? 'needs-action' }));
  return {
    id: uid,
    calendarId,
    title: unescapeText(get('SUMMARY')?.value ?? ''),
    description: get('DESCRIPTION') ? unescapeText(get('DESCRIPTION').value) : null,
    location: get('LOCATION') ? unescapeText(get('LOCATION').value) : null,
    start: start.value,
    end: end.value,
    allDay: start.allDay,
    recurring: props.some((p) => p.name === 'RRULE' || p.name === 'RDATE'),
    attendees,
  };
}

const icsDateTime = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsDate = (d) => d.replace(/-/g, '');

function whenLine(name, value, allDay) {
  if (allDay) return `${name};VALUE=DATE:${icsDate(value)}`;
  return /Z$/.test(value) ? `${name}:${icsDateTime(value)}` : `${name}:${value.replace(/[-:]/g, '')}`;
}

function attendeeLine(email, status = 'needs-action') {
  return `ATTENDEE;PARTSTAT=${STATUS_OUT[status]};RSVP=TRUE;CUTYPE=INDIVIDUAL:mailto:${email}`;
}

export function buildEvent(uid, e, organizerEmail) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Commons//calendar/v1//EN', 'BEGIN:VEVENT',
    `UID:${uid}`, `DTSTAMP:${icsDateTime(new Date().toISOString())}`,
    whenLine('DTSTART', e.start, e.allDay), whenLine('DTEND', e.end, e.allDay),
    `SUMMARY:${escapeText(e.title)}`,
  ];
  if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
  if (e.attendees.length) {
    lines.push(`ORGANIZER:mailto:${organizerEmail}`);
    for (const a of e.attendees) lines.push(attendeeLine(a));
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Rewrite named top-level VEVENT properties, leaving everything else untouched. */
export function rewriteEvent(ics, { remove = [], add = [] }) {
  const lines = unfold(ics);
  const out = [];
  let inEvent = false;
  let depth = 0;
  for (const l of lines) {
    if (l === 'BEGIN:VEVENT' && !inEvent) {
      inEvent = true;
      out.push(l);
      continue;
    }
    if (inEvent && /^BEGIN:/i.test(l)) depth++;
    if (inEvent && /^END:/i.test(l)) {
      if (depth === 0) {
        out.push(...add);
        inEvent = false;
        out.push(l);
        continue;
      }
      depth--;
    }
    if (inEvent && depth === 0 && !/^END:/i.test(l)) {
      const n = l.split(/[;:]/, 1)[0].toUpperCase();
      if (remove.includes(n)) continue;
    }
    out.push(l);
  }
  return `${out.map(fold).join('\r\n')}\r\n`;
}

// ---- adapter -------------------------------------------------------------

export function createNextcloudCalendar(config = {}) {
  const nc = createNcClient({ ...config, makeError: (c, m, d) => new CalendarError(c, m, d) });
  const organizer = config.organizerEmail ? normalizeEmail(config.organizerEmail) : null;
  const root = `/remote.php/dav/calendars/${encodeURIComponent(nc.user)}`;
  const urlFor = (calId, uid) => `${root}/${encodeURIComponent(calId)}/${uid === undefined ? '' : `${encodeURIComponent(uid)}.ics`}`;
  const refuseInvites = () => new CalendarError('unsupported', UNSUPPORTED.invites);

  async function calendars() {
    const res = await nc.dav(
      'PROPFIND', `${root}/`,
      { headers: { depth: '1', 'content-type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:displayname/><d:resourcetype/><oc:invite/></d:prop></d:propfind>' },
      'calendars',
    );
    return xmlBlocks(res.text(), 'response')
      .filter((r) => /<(?:[\w-]+:)?calendar\b/.test(xmlBlocks(r, 'resourcetype')[0] ?? ''))
      .map((r) => {
        const uri = decodeURIComponent((xmlText(r, 'href') ?? '').replace(/\/+$/, '').split('/').pop());
        const groups = xmlBlocks(r, 'user').map((u) => /principals\/groups\/([^<]+)/.exec(xmlText(u, 'href') ?? '')?.[1]).filter(Boolean).map(decodeURIComponent);
        return { id: uri, name: xmlText(r, 'displayname') ?? uri, groups };
      });
  }
  async function calendar(id) {
    const c = (await calendars()).find((x) => x.id === String(id));
    if (!c) throw new CalendarError('not_found', `calendar ${id} not found`);
    return c;
  }
  async function fetchEvent(calId, eventId) {
    if (typeof eventId !== 'string' || !eventId || /[/\\\s]/.test(eventId)) throw new CalendarError('not_found', `event ${eventId} not found`);
    const res = await nc.dav('GET', urlFor(calId, eventId), {}, `event ${eventId}`);
    const ics = res.text();
    const ev = parseEvent(ics, calId);
    if (!ev) throw new CalendarError('upstream', `event ${eventId} could not be read`);
    return { ics, ev, etag: res.headers.get('etag') };
  }
  async function put(calId, uid, ics, { etag, create } = {}) {
    const headers = { 'content-type': 'text/calendar; charset=utf-8' };
    if (create) headers['if-none-match'] = '*';
    if (etag) headers['if-match'] = etag;
    await nc.dav('PUT', urlFor(calId, uid), { headers, body: ics }, `event ${uid}`);
  }
  const refuseRecurring = (ev) => {
    if (ev.recurring) throw new CalendarError('unsupported', 'recurring events cannot be changed safely through this adapter; edit them in the calendar app');
  };

  const service = {
    async capabilities() {
      return { invites: Boolean(organizer), unsupported: organizer ? {} : { invites: UNSUPPORTED.invites } };
    },
    listCalendars: calendars,
    getCalendar: calendar,
    async listEvents(calendarId, range) {
      const { from, to } = normalizeRange(range);
      await calendar(calendarId);
      const body = `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icsDateTime(new Date(from).toISOString())}" end="${icsDateTime(new Date(to).toISOString())}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
      const res = await nc.dav('REPORT', urlFor(calendarId), { headers: { depth: '1', 'content-type': 'application/xml' }, body }, 'events');
      const events = [];
      for (const r of xmlBlocks(res.text(), 'response')) {
        const ev = parseEvent(xmlText(r, 'calendar-data') ?? '', calendarId);
        if (!ev) continue;
        const ms = (v) => Date.parse(ev.allDay ? `${v}T00:00:00Z` : v.length === 19 ? `${v}Z` : v);
        const overlaps = ms(ev.start) < to && ms(ev.end) > from;
        if (overlaps || (ev.recurring && ms(ev.start) < to)) events.push(ev);
      }
      return events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id.localeCompare(b.id)));
    },
    async getEvent(calendarId, eventId) {
      await calendar(calendarId);
      return (await fetchEvent(calendarId, eventId)).ev;
    },
    async createEvent(calendarId, input) {
      const e = normalizeEventInput(input);
      if (e.attendees.length && !organizer) throw refuseInvites();
      await calendar(calendarId);
      const uid = randomUUID();
      await put(calendarId, uid, buildEvent(uid, e, organizer), { create: true });
      return (await fetchEvent(calendarId, uid)).ev;
    },
    async updateEvent(calendarId, eventId, patch) {
      await calendar(calendarId);
      const { ics, ev, etag } = await fetchEvent(calendarId, eventId);
      const p = normalizeEventPatch(patch, ev);
      refuseRecurring(ev);
      const remove = [];
      const add = [];
      if ('title' in p) { remove.push('SUMMARY'); add.push(`SUMMARY:${escapeText(p.title)}`); }
      if ('description' in p) { remove.push('DESCRIPTION'); if (p.description) add.push(`DESCRIPTION:${escapeText(p.description)}`); }
      if ('location' in p) { remove.push('LOCATION'); if (p.location) add.push(`LOCATION:${escapeText(p.location)}`); }
      if ('start' in p || 'end' in p) {
        remove.push('DTSTART', 'DTEND', 'DURATION');
        add.push(whenLine('DTSTART', p.start ?? ev.start, ev.allDay), whenLine('DTEND', p.end ?? ev.end, ev.allDay));
      }
      const next = rewriteEvent(ics, { remove: [...remove, 'SEQUENCE', 'DTSTAMP'], add: [...add, `DTSTAMP:${icsDateTime(new Date().toISOString())}`] });
      await put(calendarId, eventId, next, { etag });
      return (await fetchEvent(calendarId, eventId)).ev;
    },
    async deleteEvent(calendarId, eventId) {
      await calendar(calendarId);
      const { ev } = await fetchEvent(calendarId, eventId);
      refuseRecurring(ev);
      await nc.dav('DELETE', urlFor(calendarId, eventId), {}, `event ${eventId}`);
    },
    async inviteAttendees(calendarId, eventId, emails) {
      if (!organizer) throw refuseInvites();
      if (!Array.isArray(emails) || emails.length === 0 || emails.length > 100) throw new CalendarError('validation', 'emails must be a non-empty array of at most 100 addresses');
      const wanted = [...new Set(emails.map(normalizeEmail))];
      await calendar(calendarId);
      const { ics, ev, etag } = await fetchEvent(calendarId, eventId);
      refuseRecurring(ev);
      const fresh = wanted.filter((e) => !ev.attendees.some((a) => a.email === e));
      if (fresh.length === 0) return ev;
      const hasOrganizer = unfold(ics).some((l) => /^ORGANIZER[;:]/i.test(l));
      const add = [...(hasOrganizer ? [] : [`ORGANIZER:mailto:${organizer}`]), ...fresh.map((e) => attendeeLine(e))];
      await put(calendarId, eventId, rewriteEvent(ics, { remove: ['DTSTAMP'], add: [...add, `DTSTAMP:${icsDateTime(new Date().toISOString())}`] }), { etag });
      return (await fetchEvent(calendarId, eventId)).ev;
    },
  };
  return service;
}

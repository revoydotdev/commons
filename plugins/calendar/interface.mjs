// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * calendar/v1: shared group calendars, their events, and invitations.
 *
 * A provider exposes a `calendar` service with these async methods:
 *
 *   capabilities()                                   -> Capabilities
 *   listCalendars()                                  -> Calendar[]
 *   getCalendar(calendarId)                          -> Calendar        (throws not_found)
 *   listEvents(calendarId, { from, to })             -> Event[]         (ordered by start)
 *   getEvent(calendarId, eventId)                    -> Event
 *   createEvent(calendarId, input)                   -> Event
 *   updateEvent(calendarId, eventId, patch)          -> Event
 *   deleteEvent(calendarId, eventId)                 -> void
 *   inviteAttendees(calendarId, eventId, emails)     -> Event           (needs capabilities().invites)
 *
 * Shapes:
 *   Calendar  { id, name, groups: string[] }
 *   Event     { id, calendarId, title, description: string|null, location: string|null,
 *               start, end, allDay, recurring, attendees: [{ email, status }] }
 *   input     { title, start, end, allDay?, description?, location?, attendees?: string[] }
 *   patch     any subset of title, start, end, description, location; null clears
 *             description and location.
 *
 * Times: timed events are ISO 8601 UTC strings. All-day events are
 * `YYYY-MM-DD` with `end` exclusive (an event for one day has end = start + 1
 * day), as in iCalendar. `listEvents` returns events that overlap [from, to).
 * Attendee status is 'needs-action' | 'accepted' | 'declined' | 'tentative'.
 *
 * Semantics (see conformance.mjs):
 *  - Recurring events are read as their master with `recurring: true` and are
 *    not expanded; a provider that cannot edit a recurring event safely must
 *    refuse updates and deletes of one with `unsupported`, never rewrite the rule.
 *  - Updates are patches and must preserve everything the interface does not
 *    model (reminders, custom properties).
 *  - Inviting an attendee already on the event changes nothing (idempotent);
 *    existing attendees keep their status.
 *  - `inviteAttendees` hands the invitation to the server's scheduling, which
 *    sends the mail. A provider must not claim `invites` unless it does.
 */

export const INTERFACE_ID = 'calendar/v1';

export const CAPABILITY_KEYS = Object.freeze(['invites']);

export const ATTENDEE_STATUSES = Object.freeze(['needs-action', 'accepted', 'declined', 'tentative']);

export class CalendarError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'CalendarError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const bad = (m) => new CalendarError('validation', m);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export function normalizeEmail(v) {
  if (typeof v !== 'string' || !EMAIL_RE.test(v.trim())) throw bad('attendee must be an email address');
  return v.trim().toLowerCase();
}

function normalizeDate(v, allDay, what) {
  if (allDay) {
    if (typeof v !== 'string' || !DATE_RE.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
      throw bad(`${what} must be a real YYYY-MM-DD date for an all-day event`);
    }
    return v;
  }
  const ms = typeof v === 'string' && !DATE_RE.test(v) ? Date.parse(v) : NaN;
  if (Number.isNaN(ms)) throw bad(`${what} must be an ISO 8601 date-time`);
  return new Date(ms).toISOString();
}

function text(v, what, max) {
  if (typeof v !== 'string') throw bad(`${what} must be a string`);
  if (v.length > max) throw bad(`${what} is longer than ${max} characters`);
  return v;
}

/** Validate a whole new event. */
export function normalizeEventInput(input) {
  if (!input || typeof input !== 'object') throw bad('event must be an object');
  const allDay = input.allDay === true;
  if (typeof input.title !== 'string' || !input.title.trim()) throw bad('title is required');
  const out = {
    title: text(input.title.trim(), 'title', 255),
    allDay,
    start: normalizeDate(input.start, allDay, 'start'),
    end: normalizeDate(input.end, allDay, 'end'),
    description: input.description == null ? null : text(input.description, 'description', 20000),
    location: input.location == null ? null : text(input.location, 'location', 500),
    attendees: [],
  };
  if (out.end <= out.start) throw bad('end must be after start');
  if (input.attendees !== undefined) {
    if (!Array.isArray(input.attendees) || input.attendees.length > 100) throw bad('attendees must be an array of at most 100 emails');
    out.attendees = [...new Set(input.attendees.map(normalizeEmail))];
  }
  return out;
}

/** Validate a patch against the current event (allDay cannot be changed by a patch). */
export function normalizeEventPatch(patch, current) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('patch must be an object');
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case 'title':
        if (typeof v !== 'string' || !v.trim()) throw bad('title cannot be empty');
        out.title = text(v.trim(), 'title', 255);
        break;
      case 'description':
        out.description = v === null ? null : text(v, 'description', 20000);
        break;
      case 'location':
        out.location = v === null ? null : text(v, 'location', 500);
        break;
      case 'start':
      case 'end':
        out[k] = normalizeDate(v, current.allDay, k);
        break;
      default:
        throw bad(`cannot patch "${k}"`);
    }
  }
  const start = out.start ?? current.start;
  const end = out.end ?? current.end;
  if (end <= start) throw bad('end must be after start');
  return out;
}

export function normalizeRange(range) {
  if (!range || typeof range !== 'object') throw bad('{ from, to } is required');
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  if (Number.isNaN(from) || Number.isNaN(to)) throw bad('from and to must be ISO 8601 date-times');
  if (to <= from) throw bad('to must be after from');
  if (to - from > 400 * 86_400_000) throw bad('range is longer than 400 days');
  return { from, to };
}

export const CALENDAR_METHODS = Object.freeze([
  'capabilities',
  'listCalendars',
  'getCalendar',
  'listEvents',
  'getEvent',
  'createEvent',
  'updateEvent',
  'deleteEvent',
  'inviteAttendees',
]);

export function assertCalendarService(service) {
  for (const m of CALENDAR_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`calendar/v1 service is missing ${m}()`);
  }
  return service;
}

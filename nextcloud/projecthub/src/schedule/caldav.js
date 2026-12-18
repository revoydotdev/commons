// Minimal CalDAV client for ONE calendar collection.
//
// Event shape used everywhere:
// { href, etag, uid, title, description, location, start: Date, end: Date,
//   allDay, recurring, rrule, organizer, attendees, raw }
//
// organizer: { email, name } | null; attendees: [{ email, name, partstat, role, cutype }].
// raw from listEvents is the SERVER-EXPANDED copy (<c:expand>: UTC times, no VTIMEZONE); it is for
// display only and is never written back. saveEvent always GETs the stored object first.
//
// allDay events: start is local midnight of the first day; end is the EXCLUSIVE
// local midnight after the last day (iCal DTEND semantics).

import axios from '@nextcloud/axios'

const DAV_NS = 'DAV:'
const CALDAV_NS = 'urn:ietf:params:xml:ns:caldav'
const ICS_TYPE = 'text/calendar; charset=utf-8'
const SET_PROPS = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'DTSTART', 'DTEND', 'DURATION'])

/* ---------- text & line helpers ---------- */

function escapeText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n')
}

function unescapeText(value) {
  return String(value ?? '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c))
}

// Split "NAME;PARAM=V:value" at the first colon that is not inside quotes.
function splitProp(line) {
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') inQuotes = !inQuotes
    else if (c === ':' && !inQuotes) return [line.slice(0, i), line.slice(i + 1)]
  }
  return [line, '']
}

// Split at semicolons that are not inside a quoted parameter value (CN="Doe; Jane").
function splitParams(head) {
  const parts = []
  let cur = ''
  let inQuotes = false
  for (const c of head) {
    if (c === '"') inQuotes = !inQuotes
    if (c === ';' && !inQuotes) {
      parts.push(cur)
      cur = ''
    } else {
      cur += c
    }
  }
  parts.push(cur)
  return parts
}

function parseParams(head) {
  const params = Object.create(null)
  for (const part of splitParams(head).slice(1)) {
    const eq = part.indexOf('=')
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return params
}

// RFC 6868 caret escapes in parameter values (^n newline, ^' quote, ^^ caret).
function unescapeParam(v) {
  return String(v ?? '').replace(/\^([n'^])/g, (_, c) => (c === 'n' ? ' ' : c === "'" ? '"' : '^'))
}

// A parameter value as written: control characters and DQUOTE dropped (not allowed inside a
// quoted value), quoted when it contains ; : or ,.
function paramValue(v) {
  // eslint-disable-next-line no-control-regex
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f"]/g, ' ').replace(/\s+/g, ' ').trim()
  return /[;:,]/.test(s) ? `"${s}"` : s
}

// "mailto:Ana@Example.org" -> "ana@example.org" (comparison key); '' when not a mailto address.
export function emailKey(calAddress) {
  const v = String(calAddress ?? '').trim()
  const m = /^mailto:(.+)$/i.exec(v)
  return m ? m[1].trim().toLowerCase() : ''
}

function cleanEmail(email) {
  // eslint-disable-next-line no-control-regex
  const e = String(email ?? '').replace(/[\u0000-\u0020\u007f"<>]/g, '')
  if (!/^[^@]+@[^@]+$/.test(e)) throw new Error('caldav: not an email address')
  return e
}

/**
 * The ATTENDEE line for a newly invited person, unfolded.
 * @param {{ email: string, name?: string }} person
 * @returns {string}
 */
export function attendeeLine(person) {
  const cn = paramValue(person.name)
  return `ATTENDEE${cn ? `;CN=${cn}` : ''};CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${cleanEmail(person.email)}`
}

function organizerLine(person) {
  const cn = paramValue(person.name)
  return `ORGANIZER${cn ? `;CN=${cn}` : ''}:mailto:${cleanEmail(person.email)}`
}

function unfoldLines(text) {
  return String(text)
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
}

// Fold one logical line at 75 octets (RFC 5545 3.1). Returns physical lines.
function foldLine(line) {
  const enc = new TextEncoder()
  if (enc.encode(line).length <= 75) return [line]
  const out = []
  let cur = ''
  let bytes = 0
  let limit = 75
  for (const ch of line) {
    const b = enc.encode(ch).length
    if (bytes + b > limit) {
      out.push(cur)
      cur = ''
      bytes = 0
      limit = 74 // continuation lines carry a leading space
    }
    cur += ch
    bytes += b
  }
  out.push(cur)
  return out.map((l, i) => (i === 0 ? l : ` ${l}`))
}

/* ---------- date helpers ---------- */

function pad(n, width = 2) {
  return String(n).padStart(width, '0')
}

function fmtUtc(d) {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  )
}

function fmtDate(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}

// Convert wall-clock time in an IANA zone to epoch ms. Falls back to local time.
function zonedToUtcMs(y, mo, d, h, mi, s, tz) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s)
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    let t = wall
    for (let i = 0; i < 2; i++) {
      const p = {}
      for (const part of fmt.formatToParts(new Date(t))) {
        if (part.type !== 'literal') p[part.type] = Number(part.value)
      }
      const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second)
      t = wall - (asUtc - t)
    }
    return t
  } catch {
    return new Date(y, mo - 1, d, h, mi, s).getTime()
  }
}

// Parse a DTSTART/DTEND-style property. Returns { date, allDay } or null.
function parseDateProp(prop) {
  if (!prop) return null
  const v = prop.value.trim()
  const dateOnly = /^\d{8}$/.test(v) || (prop.params.VALUE || '').toUpperCase() === 'DATE'
  if (dateOnly) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(v)
    if (!m) return null
    return { date: new Date(+m[1], +m[2] - 1, +m[3]), allDay: true }
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v)
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  let ms
  if (m[7] === 'Z') ms = Date.UTC(y, mo - 1, d, h, mi, s)
  else if (prop.params.TZID) ms = zonedToUtcMs(y, mo, d, h, mi, s, prop.params.TZID)
  else ms = new Date(y, mo - 1, d, h, mi, s).getTime()
  return { date: new Date(ms), allDay: false }
}

// RFC 5545 DURATION -> milliseconds.
function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v).trim())
  if (!m) return 0
  const n = (x) => Number(x || 0)
  const ms = ((n(m[2]) * 7 + n(m[3])) * 86400 + n(m[4]) * 3600 + n(m[5]) * 60 + n(m[6])) * 1000
  return m[1] === '-' ? -ms : ms
}

/* ---------- parsing ---------- */

// Parse every VEVENT in one calendar object. VTODO and nested components are skipped.
function parseCalendarObject(text) {
  const events = []
  let cur = null
  let depth = 0
  for (const line of unfoldLines(text)) {
    const [head, value] = splitProp(line)
    const name = head.split(';')[0].toUpperCase()
    const v = value.trim().toUpperCase()
    if (!cur) {
      if (name === 'BEGIN' && v === 'VEVENT') {
        cur = Object.create(null)
        depth = 0
      }
      continue
    }
    if (name === 'BEGIN') {
      depth++
      continue
    }
    if (name === 'END') {
      if (depth > 0) {
        depth--
        continue
      }
      if (v === 'VEVENT') {
        events.push(cur)
        cur = null
      }
      continue
    }
    if (depth > 0) continue // VALARM etc. must not leak into event props
    ;(cur[name] ??= []).push({ params: parseParams(head), value })
  }
  return events.map(toEvent).filter(Boolean)
}

function toEvent(p) {
  const first = (n) => p[n]?.[0]
  const startInfo = parseDateProp(first('DTSTART'))
  if (!startInfo) return null
  const { date: start, allDay } = startInfo
  let end
  const dtend = parseDateProp(first('DTEND'))
  if (dtend) end = dtend.date
  else if (first('DURATION')) end = new Date(start.getTime() + parseDuration(first('DURATION').value))
  else end = allDay ? addDays(start, 1) : start
  const rrule = first('RRULE')?.value ?? null
  const org = first('ORGANIZER')
  const organizer = org && emailKey(org.value)
    ? { email: emailKey(org.value), name: unescapeParam(org.params.CN || '') }
    : null
  const attendees = (p.ATTENDEE || [])
    .filter((a) => emailKey(a.value))
    .map((a) => ({
      email: emailKey(a.value),
      name: unescapeParam(a.params.CN || ''),
      partstat: (a.params.PARTSTAT || 'NEEDS-ACTION').toUpperCase(),
      role: (a.params.ROLE || 'REQ-PARTICIPANT').toUpperCase(),
      cutype: (a.params.CUTYPE || 'INDIVIDUAL').toUpperCase(),
    }))
  return {
    href: null,
    etag: null,
    uid: unescapeText(first('UID')?.value ?? ''),
    title: unescapeText(first('SUMMARY')?.value ?? ''),
    description: unescapeText(first('DESCRIPTION')?.value ?? ''),
    location: unescapeText(first('LOCATION')?.value ?? ''),
    start,
    end,
    allDay,
    recurring: rrule !== null || first('RECURRENCE-ID') !== undefined,
    rrule,
    organizer,
    attendees,
    raw: null,
  }
}

function textOf(el, ns, local) {
  const node = el.getElementsByTagNameNS(ns, local)[0]
  return node ? node.textContent : null
}

/**
 * Parse a CalDAV 207 multistatus into events.
 * @param {string} multistatusXml
 * @returns {Array<object>} events
 */
export function parseEvents(multistatusXml) {
  const doc = new DOMParser().parseFromString(String(multistatusXml), 'application/xml')
  const out = []
  for (const resp of Array.from(doc.getElementsByTagNameNS(DAV_NS, 'response'))) {
    const calData = textOf(resp, CALDAV_NS, 'calendar-data')
    if (calData == null) continue
    const href = textOf(resp, DAV_NS, 'href')
    const etag = textOf(resp, DAV_NS, 'getetag')
    for (const ev of parseCalendarObject(calData)) {
      out.push({ ...ev, href, etag: etag ?? null, raw: calData })
    }
  }
  return out
}

/* ---------- serialisation ---------- */

// Local wall-clock "YYYYMMDDTHHMMSS" of a Date in an IANA zone; null if the zone is unknown.
function fmtZoned(d, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d)
    const g = (t) => parts.find((x) => x.type === t).value
    return `${g('year')}${g('month')}${g('day')}T${g('hour')}${g('minute')}${g('second')}`
  } catch {
    return null
  }
}

function eventProps(event, tz = null) {
  const out = []
  if (event.allDay) {
    out.push(`DTSTART;VALUE=DATE:${fmtDate(event.start)}`)
    let end = event.end
    if (!(end > event.start)) end = addDays(event.start, 1)
    out.push(`DTEND;VALUE=DATE:${fmtDate(end)}`)
  } else if (tz && fmtZoned(event.start, tz)) {
    const tzp = /[;:,]/.test(tz) ? `"${tz}"` : tz
    out.push(`DTSTART;TZID=${tzp}:${fmtZoned(event.start, tz)}`)
    out.push(`DTEND;TZID=${tzp}:${fmtZoned(event.end ?? event.start, tz)}`)
  } else {
    out.push(`DTSTART:${fmtUtc(event.start)}`)
    out.push(`DTEND:${fmtUtc(event.end ?? event.start)}`)
  }
  out.push(`SUMMARY:${escapeText(event.title)}`)
  if (event.description) out.push(`DESCRIPTION:${escapeText(event.description)}`)
  if (event.location) out.push(`LOCATION:${escapeText(event.location)}`)
  return out
}

/**
 * Build a full VCALENDAR with one VEVENT (CRLF line endings; timed events in UTC, or in
 * event.timezone when the event repeats).
 * @param {object} event
 * @returns {string}
 */
export function buildIcs(event) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Commons ProjectHub//EN',
    'BEGIN:VEVENT',
    `UID:${escapeText(event.uid)}`,
    `DTSTAMP:${fmtUtc(new Date())}`,
    // A repeating UTC time drifts an hour across daylight saving; local time in the creator's zone does not.
    ...eventProps(event, event.rrule && !event.allDay && event.timezone ? event.timezone : null),
  ]
  if (event.rrule) lines.push(`RRULE:${event.rrule}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.flatMap(foldLine).join('\r\n') + '\r\n'
}

/**
 * Apply title/description/location/start/end to the first VEVENT of an existing
 * calendar object. Every other line (RRULE, VALARM, VTIMEZONE, X-, ...) is preserved verbatim.
 *
 * event.attendeeChanges (optional) = { add: [{ email, name }], remove: [email], organizer: { email, name } | null }:
 * ATTENDEE lines whose address is in `remove` are dropped; each `add` address not already an
 * attendee gets a new NEEDS-ACTION/RSVP line; other attendees' lines (with their PARTSTAT) are left
 * alone. ORGANIZER is written from `organizer` only when the event has none and people are added.
 * When the saved event has attendees, SEQUENCE is incremented and DTSTAMP renewed (RFC 5546), so
 * mail clients take Nextcloud's iTIP update as a newer version.
 * @param {string} rawIcs
 * @param {object} event
 * @returns {string}
 */
export function updateIcs(rawIcs, event) {
  const lines = String(rawIcs).split(/\r?\n/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()

  // Group physical lines into logical lines (continuations stay attached).
  const groups = []
  for (const l of lines) {
    if ((l[0] === ' ' || l[0] === '\t') && groups.length) groups[groups.length - 1].push(l)
    else groups.push([l])
  }
  const logicalOf = (g) => g[0] + g.slice(1).map((s) => s.slice(1)).join('')
  const nameOf = (s) => splitProp(s)[0].split(';')[0].toUpperCase()
  const valueOf = (s) => splitProp(s)[1].trim().toUpperCase()

  const b = groups.findIndex((g) => {
    const s = logicalOf(g)
    return nameOf(s) === 'BEGIN' && valueOf(s) === 'VEVENT'
  })
  if (b < 0) throw new Error('updateIcs: no VEVENT in calendar object')
  let e = -1
  for (let j = b + 1; j < groups.length; j++) {
    const s = logicalOf(groups[j])
    if (nameOf(s) === 'END' && valueOf(s) === 'VEVENT') {
      e = j
      break
    }
  }
  if (e < 0) throw new Error('updateIcs: unterminated VEVENT')

  // Keep the original zone of a timed DTSTART so an edit does not rewrite it to UTC.
  let tz = null
  {
    let d = 0
    for (let j = b + 1; j < e; j++) {
      const sl = logicalOf(groups[j])
      const n = nameOf(sl)
      if (n === 'BEGIN') d++
      else if (n === 'END') d--
      else if (d === 0 && n === 'DTSTART') {
        const m = /;TZID=("[^"]*"|[^;:]*)/i.exec(splitProp(sl)[0])
        if (m) tz = m[1].replace(/^"|"$/g, '')
      }
    }
  }

  const changes = event.attendeeChanges || null
  const removeSet = new Set((changes?.remove || []).map((x) => String(x).trim().toLowerCase()))
  const present = new Set()
  let hasOrganizer = false
  let sequence = null
  let dtstamp = null

  const kept = []
  let depth = 0
  for (let j = b + 1; j < e; j++) {
    const g = groups[j]
    const sl = logicalOf(g)
    const n = nameOf(sl)
    if (n === 'BEGIN') depth++
    else if (n === 'END') depth--
    else if (depth === 0 && SET_PROPS.has(n)) continue
    else if (depth === 0 && n === 'ORGANIZER') hasOrganizer = true
    else if (depth === 0 && n === 'ATTENDEE') {
      const key = emailKey(splitProp(sl)[1])
      if (key && removeSet.has(key)) continue
      if (key) present.add(key)
    } else if (depth === 0 && n === 'SEQUENCE') {
      sequence = { index: kept.length, length: g.length, value: parseInt(splitProp(sl)[1], 10) || 0 }
    } else if (depth === 0 && n === 'DTSTAMP') {
      dtstamp = { index: kept.length, length: g.length }
    }
    kept.push(...g)
  }

  const extra = []
  if (changes) {
    const adds = []
    for (const person of changes.add || []) {
      const key = String(person?.email ?? '').trim().toLowerCase()
      if (!key || present.has(key)) continue
      present.add(key)
      adds.push(person)
    }
    if (adds.length && !hasOrganizer) {
      if (!changes.organizer?.email) throw new Error('updateIcs: an ORGANIZER address is needed to invite people')
      extra.push(organizerLine(changes.organizer))
    }
    for (const person of adds) extra.push(attendeeLine(person))
    // A scheduled event: bump SEQUENCE and renew DTSTAMP so the iTIP REQUEST/CANCEL is a newer version.
    if (present.size > 0 || removeSet.size > 0) {
      const seq = `SEQUENCE:${sequence ? sequence.value + 1 : 1}`
      const stamp = `DTSTAMP:${fmtUtc(new Date())}`
      // Replace the later line first so the earlier index stays valid.
      const edits = [
        sequence ? { ...sequence, line: seq } : null,
        dtstamp ? { ...dtstamp, line: stamp } : null,
      ].filter(Boolean).sort((x, y) => y.index - x.index)
      for (const ed of edits) kept.splice(ed.index, ed.length, ed.line)
      if (!sequence) extra.push(seq)
      if (!dtstamp) extra.push(stamp)
    }
  }

  const newLines = [...eventProps(event, event.allDay ? null : tz), ...extra].flatMap(foldLine)
  const out = [
    ...groups.slice(0, b + 1).flat(),
    ...kept,
    ...newLines,
    ...groups.slice(e).flat(),
  ]
  return out.join('\r\n') + '\r\n'
}

/* ---------- network ---------- */

function newUid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function etagOf(res) {
  const h = res?.headers || {}
  return h.etag ?? h.ETag ?? null
}

/**
 * REPORT calendar-query for VEVENTs in [rangeStart, rangeEnd), recurrences expanded server-side.
 * @param {string} calendarHref server-absolute collection path ending in '/'
 * @param {{signal?: AbortSignal}} [opts] signal cancels the request
 * @returns {Promise<Array<object>>}
 */
export async function listEvents(calendarHref, rangeStart, rangeEnd, { signal } = {}) {
  const a = fmtUtc(rangeStart)
  const b = fmtUtc(rangeEnd)
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    `<c:calendar-query xmlns:d="${DAV_NS}" xmlns:c="${CALDAV_NS}">` +
    '<d:prop><d:getetag/><c:calendar-data>' +
    `<c:expand start="${a}" end="${b}"/>` +
    '</c:calendar-data></d:prop>' +
    '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
    `<c:time-range start="${a}" end="${b}"/>` +
    '</c:comp-filter></c:comp-filter></c:filter>' +
    '</c:calendar-query>'
  const res = await axios.request({
    method: 'REPORT',
    url: calendarHref,
    headers: { Depth: '1', 'Content-Type': 'application/xml' },
    data: body,
    ...(signal ? { signal } : {}),
  })
  return parseEvents(String(res.data ?? ''))
}

/** The event changed on the server since it was loaded (etag mismatch or 412 on PUT). */
export class EventConflictError extends Error {
  constructor() {
    super('The event was changed by someone else.')
    this.name = 'EventConflictError'
    this.conflict = true
  }
}

/**
 * Create (event.href null) or update an event. Returns the saved event. An update GETs the
 * stored (unexpanded) object, applies the changes with updateIcs and PUTs it with If-Match;
 * throws EventConflictError when the event changed meanwhile.
 * @param {string} calendarHref
 * @param {object} event
 * @returns {Promise<object>}
 */
export async function saveEvent(calendarHref, event) {
  if (!event.href) {
    const uid = event.uid || newUid()
    const ev = { ...event, uid }
    const raw = buildIcs(ev)
    const url = `${calendarHref}${encodeURIComponent(uid)}.ics`
    const res = await axios.request({
      method: 'PUT',
      url,
      headers: { 'If-None-Match': '*', 'Content-Type': ICS_TYPE },
      data: raw,
    })
    return { ...ev, href: url, etag: etagOf(res), raw }
  }

  // Always start from the stored object: event.raw from listEvents is the server-expanded copy
  // (UTC times, VTIMEZONE dropped) and must never be PUT back.
  const got = await axios.request({ method: 'GET', url: event.href, responseType: 'text' })
  const raw = String(got.data ?? '')
  const fresh = etagOf(got)
  // Changed since the dialog was opened: the form shows stale values, so do not overwrite.
  if (event.etag && fresh && event.etag !== fresh) throw new EventConflictError()
  const etag = fresh ?? event.etag ?? null
  const next = updateIcs(raw, event)
  const headers = { 'Content-Type': ICS_TYPE }
  if (etag) headers['If-Match'] = etag
  let res
  try {
    res = await axios.request({ method: 'PUT', url: event.href, headers, data: next })
  } catch (err) {
    if (err?.response?.status === 412) throw new EventConflictError()
    throw err
  }
  const { attendeeChanges, ...rest } = event
  const saved = parseCalendarObject(next)[0] || {}
  return {
    ...rest,
    organizer: saved.organizer ?? rest.organizer ?? null,
    attendees: saved.attendees ?? rest.attendees ?? [],
    etag: etagOf(res) ?? etag,
    raw: next,
  }
}

/**
 * DELETE an event; If-Match is sent when an etag is given.
 * @param {string} href
 * @param {string} [etag]
 */
export async function deleteEvent(href, etag) {
  const headers = etag ? { 'If-Match': etag } : {}
  await axios.request({ method: 'DELETE', url: href, headers })
}

/**
 * URL (path) that opens one event in the Calendar app's editor. Calendar's object id is the
 * base64 of the object's DAV path and the recurrence id is the occurrence start in unix seconds.
 * @param {object} event parsed event (href, start)
 * @param {string} base webroot-prefixed Calendar app path, e.g. generateUrl('/apps/calendar')
 * @returns {string}
 */
export function calendarEditUrl(event, base) {
  const path = new URL(event.href, 'http://x').pathname
  const id = btoa(decodeURIComponent(path))
  const ts = Math.floor(event.start.getTime() / 1000)
  return `${base}/dayGridMonth/now/edit/sidebar/${id}/${ts}`
}

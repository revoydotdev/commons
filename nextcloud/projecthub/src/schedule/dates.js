// Pure date helpers for the project Schedule view.
//
// Conventions:
// - All dates are local-time Date objects. "Day" means local calendar day.
// - Weeks start on Monday.
// - An all-day event's `end` is exclusive (iCalendar DTEND), so an event with
//   start = Mar 3 00:00 and end = Mar 5 00:00 covers Mar 3 and Mar 4 only.
//   Timed events are treated the same way: a timed event that ends exactly at
//   midnight does not spill onto the next day.

const pad = (n) => String(n).padStart(2, '0')

export function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

export function firstOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

// Returns the first day of the month `months` away from `date`.
export function addMonths(date, months) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1)
}

export function isSameDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate()
  )
}

export function isSameMonth(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
}

// 'YYYY-MM-DD' for a local day. Stable across timezones, usable as a Map key.
export function dayKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Monday on or before `date`, at local midnight.
export function mondayOnOrBefore(date) {
  const offset = (date.getDay() + 6) % 7
  return addDays(startOfDay(date), -offset)
}

// Weeks of the month grid containing `cursor`: an array of rows, each an
// array of 7 local-midnight Dates from Monday to Sunday. Always whole weeks,
// so leading and trailing days from neighbouring months are included.
export function monthGrid(cursor) {
  const first = firstOfMonth(cursor)
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const leading = (first.getDay() + 6) % 7
  const weekCount = Math.ceil((leading + daysInMonth) / 7)
  const start = mondayOnOrBefore(first)
  const weeks = []
  for (let w = 0; w < weekCount; w += 1) {
    const row = []
    for (let d = 0; d < 7; d += 1) row.push(addDays(start, w * 7 + d))
    weeks.push(row)
  }
  return weeks
}

// Every day of the month containing `cursor`, in order.
export function monthDays(cursor) {
  const first = firstOfMonth(cursor)
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return Array.from({ length: count }, (_, i) => addDays(first, i))
}

// The month itself: [start, end). end is the first day of the next month.
export function monthRange(cursor) {
  const start = firstOfMonth(cursor)
  return { start, end: addMonths(start, 1) }
}

// The visible grid: [start, end), covering every cell monthGrid() renders.
// This is the range to fetch so that spill-over events show in the grid.
export function gridRange(cursor) {
  const weeks = monthGrid(cursor)
  const last = weeks[weeks.length - 1][6]
  return { start: weeks[0][0], end: addDays(last, 1) }
}

// First and last covered local day for an event (last is inclusive).
export function eventSpan(event) {
  const first = startOfDay(event.start)
  if (!(event.end instanceof Date) || !(event.end > event.start)) {
    return { first, last: first }
  }
  const last = startOfDay(new Date(event.end.getTime() - 1))
  return { first, last: last < first ? first : last }
}

// Groups events by the days they touch. `days` is the list of days to
// produce buckets for (e.g. the grid); events outside it are dropped.
// Returns Map<dayKey, Event[]>, each list sorted with sortEvents().
export function groupEventsByDay(events, days) {
  const buckets = new Map()
  if (!days.length) return buckets
  for (const day of days) buckets.set(dayKey(day), [])
  const lo = startOfDay(days[0])
  const hi = startOfDay(days[days.length - 1])
  for (const event of events || []) {
    if (!(event.start instanceof Date) || Number.isNaN(event.start.getTime())) continue
    const { first, last } = eventSpan(event)
    const from = first < lo ? lo : first
    const to = last > hi ? hi : last
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const bucket = buckets.get(dayKey(d))
      if (bucket) bucket.push(event)
    }
  }
  for (const list of buckets.values()) list.sort(sortEvents)
  return buckets
}

// All-day first, then by start time, then by title.
export function sortEvents(a, b) {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1
  const diff = a.start.getTime() - b.start.getTime()
  if (diff !== 0) return diff
  return String(a.title || '').localeCompare(String(b.title || ''))
}

export function monthLabel(date, locale) {
  return date.toLocaleDateString(locale, { month: 'long', year: 'numeric' })
}

export function dayLabel(date, locale) {
  return date.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })
}

export function timeLabel(date, locale) {
  return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

// Short weekday names starting Monday, e.g. ['Mon', ..., 'Sun'].
export function weekdayLabels(locale) {
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => (
    new Date(2024, 0, 1 + i).toLocaleDateString(locale, { weekday: 'short' })
  ))
}

// Values for <input type="date"> and <input type="time">.
export function toDateInput(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function toTimeInput(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// Parses 'YYYY-MM-DD' (and optional 'HH:MM') as local time. Returns null if invalid.
export function parseDateInput(dateStr, timeStr = '00:00') {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '')
  const t = /^(\d{2}):(\d{2})$/.exec(timeStr || '')
  if (!d || !t) return null
  const date = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]))
  if (Number.isNaN(date.getTime()) || date.getDate() !== Number(d[3])) return null
  return date
}

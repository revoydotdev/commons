// Pure formatting helpers. relativeTime takes unix seconds; formatDue takes an
// ISO string.

const MINUTE = 60
const HOUR = 3600
const DAY = 86400

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function dayDiff(a, b) {
  return Math.round((startOfDay(a) - startOfDay(b)) / DAY / 1000)
}

function fmtRelative(value, unit, locale) {
  try {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(value, unit)
  } catch (e) {
    const n = Math.abs(value)
    return `${n} ${unit}${n === 1 ? '' : 's'} ${value < 0 ? 'ago' : 'from now'}`
  }
}

export function relativeTime(ts, now = Date.now(), locale) {
  if (ts === null || ts === undefined || Number.isNaN(Number(ts))) return ''
  const delta = Number(ts) - Math.floor(now / 1000) // negative = past
  const abs = Math.abs(delta)
  if (abs < MINUTE) return fmtRelative(0, 'second', locale)
  if (abs < HOUR) return fmtRelative(Math.round(delta / MINUTE), 'minute', locale)
  if (abs < DAY) return fmtRelative(Math.round(delta / HOUR), 'hour', locale)
  if (abs < 30 * DAY) return fmtRelative(Math.round(delta / DAY), 'day', locale)
  return new Date(Number(ts) * 1000).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })
}

// '' when there is no date. Past dates (more than a day ago) read "Overdue · <date>".
export function formatDue(iso, now = Date.now(), locale) {
  if (!iso) return ''
  const due = new Date(iso)
  if (Number.isNaN(due.getTime())) return ''
  const diff = dayDiff(due, new Date(now))
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff < 0) {
    const past = diff === -1 ? 'Yesterday' : due.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
    return `Overdue · ${past}`
  }
  return due.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
}

// Normalises the narrow no-break space ICU puts before AM/PM so text matches plainly.
function plainSpaces(s) {
  return s.replace(/[\u00A0\u202F]/g, ' ')
}

// Calendar block for an event: { month: 'OCT', day: '20' }. Empty strings when no date.
export function dateBlock(unixSeconds, locale) {
  if (unixSeconds === null || unixSeconds === undefined || Number.isNaN(Number(unixSeconds))) {
    return { month: '', day: '' }
  }
  const d = new Date(Number(unixSeconds) * 1000)
  return {
    month: d.toLocaleDateString(locale, { month: 'short' }).replace('.', '').toUpperCase(),
    day: String(d.getDate()),
  }
}

// 'All day' | '10:00 AM – 11:00 AM' | '10:00 AM' (no end) | '' (no start).
export function formatTimeRange(ev, locale) {
  if (!ev) return ''
  if (ev.allDay) return 'All day'
  if (ev.start === null || ev.start === undefined) return ''
  const opts = { hour: 'numeric', minute: '2-digit' }
  const start = new Date(Number(ev.start) * 1000).toLocaleTimeString(locale, opts)
  if (ev.end === null || ev.end === undefined || Number(ev.end) === Number(ev.start)) {
    return plainSpaces(start)
  }
  const end = new Date(Number(ev.end) * 1000).toLocaleTimeString(locale, opts)
  return plainSpaces(`${start} – ${end}`)
}

// Maps a MIME type to one of a fixed set of icon kinds.
export function mimeKind(mime) {
  const m = String(mime || '').toLowerCase()
  if (m === 'httpd/unix-directory') return 'folder'
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('audio/')) return 'audio'
  if (m.startsWith('video/')) return 'video'
  if (/spreadsheet|excel|csv|tab-separated/.test(m)) return 'sheet'
  if (/presentation|powerpoint/.test(m)) return 'presentation'
  if (/zip|tar|gzip|rar|7z|compress|archive/.test(m)) return 'archive'
  if (m.startsWith('text/') || /word|opendocument\.text|rtf/.test(m)) return 'doc'
  return 'file'
}

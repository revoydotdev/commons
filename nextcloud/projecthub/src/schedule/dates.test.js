import { describe, it, expect } from 'vitest'
import {
  startOfDay,
  addDays,
  addMonths,
  firstOfMonth,
  isSameDay,
  isSameMonth,
  dayKey,
  monthGrid,
  monthDays,
  monthRange,
  gridRange,
  eventSpan,
  groupEventsByDay,
  sortEvents,
  toDateInput,
  toTimeInput,
  parseDateInput,
} from './dates.js'

const d = (y, m, day, h = 0, min = 0) => new Date(y, m - 1, day, h, min)

describe('day arithmetic', () => {
  it('startOfDay drops the time', () => {
    expect(startOfDay(d(2026, 10, 22, 15, 30))).toEqual(d(2026, 10, 22))
  })

  it('addDays crosses month and year boundaries', () => {
    expect(addDays(d(2026, 10, 31), 1)).toEqual(d(2026, 11, 1))
    expect(addDays(d(2026, 12, 31), 1)).toEqual(d(2027, 1, 1))
    expect(addDays(d(2026, 3, 1), -1)).toEqual(d(2026, 2, 28))
  })

  it('addMonths returns the first of the target month', () => {
    expect(addMonths(d(2026, 10, 22), 1)).toEqual(d(2026, 11, 1))
    expect(addMonths(d(2026, 1, 31), -1)).toEqual(d(2025, 12, 1))
    expect(firstOfMonth(d(2026, 10, 22))).toEqual(d(2026, 10, 1))
  })

  it('isSameDay and isSameMonth compare calendar fields only', () => {
    expect(isSameDay(d(2026, 10, 22, 0, 1), d(2026, 10, 22, 23, 59))).toBe(true)
    expect(isSameDay(d(2026, 10, 22), d(2025, 10, 22))).toBe(false)
    expect(isSameMonth(d(2026, 10, 1), d(2026, 10, 31))).toBe(true)
    expect(isSameMonth(d(2026, 10, 31), d(2026, 11, 1))).toBe(false)
  })

  it('dayKey is zero-padded YYYY-MM-DD', () => {
    expect(dayKey(d(2026, 3, 4, 23, 59))).toBe('2026-03-04')
  })
})

describe('monthGrid', () => {
  it('starts on Monday and covers whole weeks (October 2026)', () => {
    // 1 Oct 2026 is a Thursday, 31 Oct a Saturday.
    const weeks = monthGrid(d(2026, 10, 22))
    expect(weeks).toHaveLength(5)
    expect(weeks.every((row) => row.length === 7)).toBe(true)
    expect(weeks[0][0]).toEqual(d(2026, 9, 28))
    expect(weeks[4][6]).toEqual(d(2026, 11, 1))
  })

  it('uses a 4-week grid when the month fits exactly (February 2021)', () => {
    // 1 Feb 2021 is a Monday and the month has 28 days.
    const weeks = monthGrid(d(2021, 2, 15))
    expect(weeks).toHaveLength(4)
    expect(weeks[0][0]).toEqual(d(2021, 2, 1))
    expect(weeks[3][6]).toEqual(d(2021, 2, 28))
  })

  it('produces 6 rows when a 31-day month starts on Saturday', () => {
    // 1 Aug 2026 is a Saturday.
    expect(monthGrid(d(2026, 8, 1))).toHaveLength(6)
  })

  it('handles a leap-year February starting on Sunday', () => {
    // 1 Feb 2026 is a Sunday; the grid starts Monday 26 Jan.
    const weeks = monthGrid(d(2026, 2, 1))
    expect(weeks[0][0]).toEqual(d(2026, 1, 26))
    expect(weeks[0][6]).toEqual(d(2026, 2, 1))
  })
})

describe('monthDays / monthRange / gridRange', () => {
  it('monthDays lists every day of the month', () => {
    const days = monthDays(d(2024, 2, 10))
    expect(days).toHaveLength(29)
    expect(days[28]).toEqual(d(2024, 2, 29))
  })

  it('monthRange is [first of month, first of next month)', () => {
    expect(monthRange(d(2026, 12, 5))).toEqual({ start: d(2026, 12, 1), end: d(2027, 1, 1) })
  })

  it('gridRange covers the visible cells, end exclusive', () => {
    expect(gridRange(d(2026, 10, 22))).toEqual({ start: d(2026, 9, 28), end: d(2026, 11, 2) })
    expect(gridRange(d(2026, 11, 1))).toEqual({ start: d(2026, 10, 26), end: d(2026, 12, 7) })
  })
})

describe('eventSpan', () => {
  it('treats an all-day DTEND as exclusive', () => {
    const span = eventSpan({ start: d(2026, 3, 3), end: d(2026, 3, 5), allDay: true })
    expect(span.first).toEqual(d(2026, 3, 3))
    expect(span.last).toEqual(d(2026, 3, 4))
  })

  it('a single all-day event (end = next midnight) covers one day', () => {
    const span = eventSpan({ start: d(2026, 3, 3), end: d(2026, 3, 4), allDay: true })
    expect(span.first).toEqual(span.last)
  })

  it('a timed event ending exactly at midnight does not spill over', () => {
    const span = eventSpan({ start: d(2026, 3, 3, 22), end: d(2026, 3, 4, 0), allDay: false })
    expect(span.last).toEqual(d(2026, 3, 3))
  })

  it('a timed event crossing midnight covers both days', () => {
    const span = eventSpan({ start: d(2026, 3, 3, 22), end: d(2026, 3, 4, 1), allDay: false })
    expect(span.last).toEqual(d(2026, 3, 4))
  })

  it('a zero-length or missing end covers only the start day', () => {
    expect(eventSpan({ start: d(2026, 3, 3, 9), end: d(2026, 3, 3, 9) }).last).toEqual(d(2026, 3, 3))
    expect(eventSpan({ start: d(2026, 3, 3, 9), end: null }).last).toEqual(d(2026, 3, 3))
  })
})

describe('groupEventsByDay', () => {
  const grid = monthDays(d(2026, 10, 1))

  it('puts a multi-day event on every day it spans', () => {
    const ev = { title: 'Retreat', allDay: true, start: d(2026, 10, 7), end: d(2026, 10, 10) }
    const map = groupEventsByDay([ev], grid)
    expect(map.get('2026-10-07')).toEqual([ev])
    expect(map.get('2026-10-08')).toEqual([ev])
    expect(map.get('2026-10-09')).toEqual([ev])
    expect(map.get('2026-10-10')).toEqual([])
  })

  it('drops events outside the given days and clamps spans at the edges', () => {
    const before = { title: 'Old', allDay: true, start: d(2026, 9, 1), end: d(2026, 9, 30) }
    const across = { title: 'Across', allDay: true, start: d(2026, 9, 29), end: d(2026, 10, 3) }
    const map = groupEventsByDay([before, across], grid)
    expect(map.size).toBe(31)
    expect(map.get('2026-10-01')).toEqual([across])
    expect(map.get('2026-10-02')).toEqual([across])
    expect(map.get('2026-10-03')).toEqual([])
  })

  it('orders all-day events first, then by start time', () => {
    const timed = { title: 'B', allDay: false, start: d(2026, 10, 5, 9), end: d(2026, 10, 5, 10) }
    const early = { title: 'A', allDay: false, start: d(2026, 10, 5, 8), end: d(2026, 10, 5, 9) }
    const allDay = { title: 'Z', allDay: true, start: d(2026, 10, 5), end: d(2026, 10, 6) }
    const list = groupEventsByDay([timed, early, allDay], grid).get('2026-10-05')
    expect(list.map((e) => e.title)).toEqual(['Z', 'A', 'B'])
  })

  it('returns an empty map when there are no days', () => {
    expect(groupEventsByDay([], []).size).toBe(0)
  })
})

describe('sortEvents', () => {
  it('breaks ties by title', () => {
    const a = { title: 'b', allDay: true, start: d(2026, 1, 1) }
    const b = { title: 'a', allDay: true, start: d(2026, 1, 1) }
    expect([a, b].sort(sortEvents)).toEqual([b, a])
  })
})

describe('input value helpers', () => {
  it('formats date and time inputs', () => {
    expect(toDateInput(d(2026, 1, 9, 7, 5))).toBe('2026-01-09')
    expect(toTimeInput(d(2026, 1, 9, 7, 5))).toBe('07:05')
  })

  it('parses valid date and time strings as local time', () => {
    expect(parseDateInput('2026-10-22', '13:45')).toEqual(d(2026, 10, 22, 13, 45))
    expect(parseDateInput('2026-10-22')).toEqual(d(2026, 10, 22))
  })

  it('rejects malformed or impossible input', () => {
    expect(parseDateInput('2026-02-30')).toBeNull()
    expect(parseDateInput('22/10/2026')).toBeNull()
    expect(parseDateInput('2026-10-22', '9am')).toBeNull()
    expect(parseDateInput('')).toBeNull()
  })
})

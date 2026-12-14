import { describe, it, expect } from 'vitest'
import { relativeTime, formatDue, dateBlock, formatTimeRange, mimeKind } from './format.js'

// Fixed local "now": 20 Oct 2026, 12:00 local time.
const NOW = new Date(2026, 9, 20, 12, 0, 0).getTime()
const NOW_S = Math.floor(NOW / 1000)

describe('relativeTime', () => {
  it('reads past and future offsets', () => {
    expect(relativeTime(NOW_S - 120, NOW, 'en')).toBe('2 minutes ago')
    expect(relativeTime(NOW_S + 7200, NOW, 'en')).toBe('in 2 hours')
    expect(relativeTime(NOW_S - 2 * 86400, NOW, 'en')).toBe('2 days ago')
  })

  it('returns empty string for missing timestamps', () => {
    expect(relativeTime(null, NOW, 'en')).toBe('')
    expect(relativeTime(undefined, NOW, 'en')).toBe('')
  })
})

describe('formatDue', () => {
  it('is empty without a date', () => {
    expect(formatDue(null, NOW)).toBe('')
    expect(formatDue('not a date', NOW)).toBe('')
  })

  it('labels today and tomorrow', () => {
    expect(formatDue(new Date(2026, 9, 20, 18).toISOString(), NOW)).toBe('Today')
    expect(formatDue(new Date(2026, 9, 21, 9).toISOString(), NOW)).toBe('Tomorrow')
  })

  it('marks past dates as overdue, including yesterday', () => {
    expect(formatDue(new Date(2026, 9, 19, 9).toISOString(), NOW)).toBe('Overdue · Yesterday')
    expect(formatDue(new Date(2026, 9, 10, 9).toISOString(), NOW)).toMatch(/^Overdue · /)
  })

  it('shows a date for future days', () => {
    const text = formatDue(new Date(2026, 10, 15, 9).toISOString(), NOW, 'en-US')
    expect(text).not.toMatch(/Overdue/)
    expect(text).toMatch(/Nov/)
  })
})

describe('dateBlock', () => {
  it('returns an uppercase month and an unpadded day', () => {
    const ts = Math.floor(new Date(2026, 9, 20, 10).getTime() / 1000)
    expect(dateBlock(ts, 'en-US')).toEqual({ month: 'OCT', day: '20' })
    const early = Math.floor(new Date(2026, 0, 3, 10).getTime() / 1000)
    expect(dateBlock(early, 'en-US')).toEqual({ month: 'JAN', day: '3' })
  })

  it('is empty without a timestamp', () => {
    expect(dateBlock(null, 'en-US')).toEqual({ month: '', day: '' })
    expect(dateBlock(undefined, 'en-US')).toEqual({ month: '', day: '' })
  })
})

describe('formatTimeRange', () => {
  const at = (h, m = 0) => Math.floor(new Date(2026, 9, 20, h, m).getTime() / 1000)

  it('says All day for all-day events', () => {
    expect(formatTimeRange({ allDay: true, start: at(0), end: at(23) }, 'en-US')).toBe('All day')
  })

  it('joins start and end with an en dash', () => {
    expect(formatTimeRange({ start: at(10), end: at(11) }, 'en-US')).toBe('10:00 AM – 11:00 AM')
  })

  it('shows only the start when there is no end', () => {
    expect(formatTimeRange({ start: at(10) }, 'en-US')).toBe('10:00 AM')
    expect(formatTimeRange({ start: at(10), end: at(10) }, 'en-US')).toBe('10:00 AM')
  })

  it('is empty without a start', () => {
    expect(formatTimeRange({}, 'en-US')).toBe('')
    expect(formatTimeRange(null, 'en-US')).toBe('')
  })
})

describe('mimeKind', () => {
  it('maps common mime types to kinds', () => {
    expect(mimeKind('application/pdf')).toBe('pdf')
    expect(mimeKind('image/png')).toBe('image')
    expect(mimeKind('audio/mpeg')).toBe('audio')
    expect(mimeKind('video/mp4')).toBe('video')
    expect(mimeKind('application/vnd.ms-excel')).toBe('sheet')
    expect(mimeKind('text/csv')).toBe('sheet')
    expect(mimeKind('application/zip')).toBe('archive')
    expect(mimeKind('application/msword')).toBe('doc')
    expect(mimeKind('text/markdown')).toBe('doc')
    expect(mimeKind('httpd/unix-directory')).toBe('folder')
  })

  it('falls back to file for unknown or missing types', () => {
    expect(mimeKind('application/x-unknown')).toBe('file')
    expect(mimeKind(undefined)).toBe('file')
    expect(mimeKind('')).toBe('file')
  })
})

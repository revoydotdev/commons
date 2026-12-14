import { describe, it, expect } from 'vitest'
import { groupByDay } from './group.js'

// Local-time constructors keep these assertions independent of the TZ the suite runs in.
const sec = (y, m, d, h = 12) => Math.floor(new Date(y, m, d, h).getTime() / 1000)
const NOW = new Date(2026, 9, 20, 15).getTime() // Tue 20 Oct 2026, 15:00 local

describe('groupByDay', () => {
  it('labels today, yesterday and older days', () => {
    const items = [
      { ts: sec(2026, 9, 20, 9), summary: 'a' },
      { ts: sec(2026, 9, 19, 18), summary: 'b' },
      { ts: sec(2026, 9, 18, 8), summary: 'c' },
    ]
    const groups = groupByDay(items, NOW, 'en-US')
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', expect.stringMatching(/Oct 18/)])
    expect(groups[0].key).toBe('2026-10-20')
    expect(groups[1].key).toBe('2026-10-19')
    expect(groups[2].key).toBe('2026-10-18')
  })

  it('puts items without a usable ts under Earlier, last', () => {
    const items = [
      { ts: undefined, summary: 'no ts' },
      { ts: sec(2026, 9, 20, 9), summary: 'today' },
      { ts: null, summary: 'null ts' },
      { ts: 'not a number', summary: 'bad ts' },
    ]
    const groups = groupByDay(items, NOW, 'en-US')
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Earlier'])
    expect(groups[1].items.map((i) => i.summary)).toEqual(['no ts', 'null ts', 'bad ts'])
  })

  it('preserves input order within and across groups', () => {
    const items = [
      { ts: sec(2026, 9, 20, 14), summary: 'first' },
      { ts: sec(2026, 9, 19, 10), summary: 'second' },
      { ts: sec(2026, 9, 20, 9), summary: 'third' },
      { ts: sec(2026, 9, 20, 8), summary: 'fourth' },
    ]
    const groups = groupByDay(items, NOW, 'en-US')
    expect(groups.map((g) => g.items.map((i) => i.summary))).toEqual([
      ['first', 'third', 'fourth'],
      ['second'],
    ])
  })

  it('returns an empty list for no items', () => {
    expect(groupByDay([], NOW, 'en-US')).toEqual([])
  })
})

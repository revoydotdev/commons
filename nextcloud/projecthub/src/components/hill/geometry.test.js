import { describe, expect, it } from 'vitest'
import { BANDS, MAX_DOTS, curvePoint, dotPoint, dotT, layout, summaryText } from './geometry.js'

describe('hill geometry', () => {
  it('curve starts and ends on the baseline and peaks mid-way', () => {
    expect(curvePoint(0).y).toBeCloseTo(180)
    expect(curvePoint(1).y).toBeCloseTo(180)
    expect(curvePoint(0.5).y).toBeCloseTo(50)
  })

  it('top card (rank 0) is nearest the crest in uphill and downhill', () => {
    expect(dotT('uphill', 0, 3)).toBeGreaterThan(dotT('uphill', 2, 3))
    expect(dotT('downhill', 0, 3)).toBeLessThan(dotT('downhill', 2, 3))
  })

  it('every dot stays inside its band', () => {
    for (const phase of ['uphill', 'crest', 'downhill']) {
      for (let n = 1; n <= MAX_DOTS; n++) {
        for (let r = 0; r < n; r++) {
          const t = dotT(phase, r, n)
          expect(t).toBeGreaterThanOrEqual(BANDS[phase][0])
          expect(t).toBeLessThanOrEqual(BANDS[phase][1])
        }
      }
    }
  })

  it('dots sit DOT_OFFSET above the curve', () => {
    const d = dotPoint(0.3)
    expect(Math.hypot(d.x - d.curve.x, d.y - d.curve.y)).toBeCloseTo(9)
    expect(d.y).toBeLessThan(d.curve.y)
  })

  it('collapses overflow beyond MAX_DOTS and keeps the cards nearest the crest', () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({ id: i, rank: i }))
    const { dots, overflow } = layout({ uphill: cards, crest: [], downhill: [] })
    expect(dots).toHaveLength(MAX_DOTS)
    expect(overflow.uphill).toBe(6)
    expect(dots[0].id).toBe(0)
  })

  it('handles empty phases and describes counts as text', () => {
    expect(layout({}).dots).toEqual([])
    expect(summaryText({ uphill: 2, crest: 1, downhill: 3, done: 4 })).toBe('2 uphill, 1 at the crest, 3 downhill, 4 done')
  })
})

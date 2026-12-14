import { describe, it, expect } from 'vitest'
import { createRangeCache, isAbortError, rangeKey, RANGE_CACHE_MAX, RANGE_CACHE_TTL_MS } from './rangeCache.js'

const d = (n) => new Date(Date.UTC(2026, 0, n))

describe('rangeCache', () => {
  it('returns fresh entries within the TTL and stale ones after it', () => {
    let t = 1000
    const c = createRangeCache({ now: () => t })
    expect(c.get('/a/', d(1), d(2))).toBeNull()
    c.set('/a/', d(1), d(2), [1])
    expect(c.get('/a/', d(1), d(2))).toEqual({ events: [1], fresh: true })
    t += RANGE_CACHE_TTL_MS - 1
    expect(c.get('/a/', d(1), d(2)).fresh).toBe(true)
    t += 1
    expect(c.get('/a/', d(1), d(2))).toEqual({ events: [1], fresh: false })
  })

  it('keys on calendar and range', () => {
    const c = createRangeCache()
    c.set('/a/', d(1), d(2), [1])
    expect(c.get('/b/', d(1), d(2))).toBeNull()
    expect(c.get('/a/', d(1), d(3))).toBeNull()
    expect(rangeKey('/a/', d(1), d(2))).toContain('2026-01-01')
  })

  it('evicts the least recently used beyond the max', () => {
    const c = createRangeCache()
    for (let i = 1; i <= RANGE_CACHE_MAX; i++) c.set('/a/', d(i), d(i + 1), [i])
    c.get('/a/', d(1), d(2)) // bump the oldest
    c.set('/a/', d(20), d(21), [20])
    expect(c.size).toBe(RANGE_CACHE_MAX)
    expect(c.get('/a/', d(1), d(2))).not.toBeNull()
    expect(c.get('/a/', d(2), d(3))).toBeNull()
  })

  it('invalidates every range of one calendar only', () => {
    const c = createRangeCache()
    c.set('/a/', d(1), d(2), [1])
    c.set('/a/', d(2), d(3), [2])
    c.set('/b/', d(1), d(2), [3])
    c.invalidate('/a/')
    expect(c.size).toBe(1)
    expect(c.get('/b/', d(1), d(2))).not.toBeNull()
  })

  it('recognises cancellation errors', () => {
    expect(isAbortError({ name: 'CanceledError' })).toBe(true)
    expect(isAbortError({ name: 'AbortError' })).toBe(true)
    expect(isAbortError({ code: 'ERR_CANCELED' })).toBe(true)
    expect(isAbortError(new Error('x'))).toBe(false)
    expect(isAbortError(null)).toBe(false)
  })
})

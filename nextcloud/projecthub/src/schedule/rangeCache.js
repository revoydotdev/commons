// Small LRU of loaded event ranges, keyed by calendar href + range start/end.
// Plain JS with an injectable clock so it can be unit-tested.

export const RANGE_CACHE_MAX = 6
export const RANGE_CACHE_TTL_MS = 60_000
/** Month navigation fetches only after the cursor has been still this long. */
export const MONTH_DEBOUNCE_MS = 200

const iso = (d) => (d instanceof Date ? d.toISOString() : String(d))

export function rangeKey(href, start, end) {
  return `${href}|${iso(start)}|${iso(end)}`
}

/** True for a request cancelled through an AbortController (axios or fetch flavour). */
export function isAbortError(err) {
  return Boolean(err) && (
    err.name === 'CanceledError' ||
    err.name === 'AbortError' ||
    err.code === 'ERR_CANCELED'
  )
}

export function createRangeCache({ max = RANGE_CACHE_MAX, ttl = RANGE_CACHE_TTL_MS, now = Date.now } = {}) {
  const map = new Map() // insertion order = recency (oldest first)

  return {
    /** @returns {{events: Array, fresh: boolean}|null} */
    get(href, start, end) {
      const key = rangeKey(href, start, end)
      const entry = map.get(key)
      if (!entry) return null
      map.delete(key)
      map.set(key, entry) // bump recency
      return { events: entry.events, fresh: now() - entry.at < ttl }
    },
    set(href, start, end, events) {
      const key = rangeKey(href, start, end)
      map.delete(key)
      map.set(key, { href, events, at: now() })
      while (map.size > max) map.delete(map.keys().next().value)
    },
    /** Drop every cached range of one calendar. */
    invalidate(href) {
      for (const [key, entry] of map) if (entry.href === href) map.delete(key)
    },
    clear() {
      map.clear()
    },
    get size() {
      return map.size
    },
  }
}

// @vitest-environment jsdom
// Request scenario for the header search (scripts/perf/nc-metrics.mjs reads recordMetric values).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recordMetric } from '../lib/testMetrics.js'
import { init } from './headerSearch.js'

const json = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve({ ocs: { data } }) })

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<header id="header"><div class="header-end"><div class="unified-search-menu"><search class="unified-search-input"><button type="button" class="unified-search-input__button" aria-expanded="false">Search</button></search></div></div></header>'
  const menu = document.querySelector('.unified-search-menu')
  menu.__vue__ = { supportsLocalSearch: false, showUnifiedSearch: false, queryText: '' }
  window.requestAnimationFrame = (cb) => cb()
  globalThis.fetch = vi.fn((url) => {
    if (url.includes('/search/providers?')) return json([{ id: 'files', name: 'Files', order: 1 }, { id: 'talk', name: 'Talk', order: 2 }])
    if (url.includes('/providers/')) return json({ entries: [] })
    return json({ entries: [] })
  })
})

afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  document.body.innerHTML = ''
})

it('requests.search.query: typing a four-letter query sends one search after the debounce', async () => {
  init()
  const btn = document.querySelector('.unified-search-input__button')
  btn.click()
  const input = document.querySelector('.ph-search__input')
  for (const v of ['b', 'bu', 'bud', 'budg']) {
    input.value = v
    input.dispatchEvent(new Event('input'))
    vi.advanceTimersByTime(40)
  }
  vi.advanceTimersByTime(1000)
  await vi.runOnlyPendingTimersAsync()
  const calls = globalThis.fetch.mock.calls.length
  recordMetric('search.query', calls)
  // one providers lookup + one request per provider (two here), for the final query only
  expect(calls).toBeLessThanOrEqual(3)
})

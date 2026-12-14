// @vitest-environment jsdom
// Request scenarios for the project bar (scripts/perf/nc-metrics.mjs reads recordMetric values).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recordMetric } from '../lib/testMetrics.js'

const ctx = (id) => ({
  project: { id, name: `Group ${id}`, url: `/p/${id}` },
  tabs: [{ key: 'wiki', label: 'Wiki', url: `/p/${id}` }, { key: 'chat', label: 'Talk', url: '/call/x' }],
})
const ok = (body) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

let fetchMock
let originalPush
let originalReplace
let listeners = []

beforeEach(() => {
  vi.useFakeTimers()
  originalPush = window.history.pushState
  originalReplace = window.history.replaceState
  listeners = []
  const add = window.addEventListener
  window.addEventListener = function (type, fn, ...rest) {
    if (type === 'ph:navigate' || type === 'popstate') listeners.push([type, fn])
    return add.call(this, type, fn, ...rest)
  }
  window.addEventListener.__orig = add
  vi.resetModules() // bar.js keeps its context cache at module scope: each scenario starts cold
  document.body.innerHTML = '<header id="header"><div class="header-start"></div></header><div id="content"></div>'
  fetchMock = vi.fn(() => Promise.resolve(ok(ctx(12))))
  window.fetch = fetchMock
})

afterEach(() => {
  vi.useRealTimers()
  window.history.pushState = originalPush
  window.history.replaceState = originalReplace
  for (const [type, fn] of listeners) window.removeEventListener(type, fn)
  window.addEventListener = window.addEventListener.__orig
  document.body.className = ''
  document.body.innerHTML = ''
  delete window.fetch
})

it('requests.bar.navigate: three SPA navigations in one collective make one context request', async () => {
  window.history.replaceState({}, '', '/apps/collectives/Hub-12/Home-1')
  await import('./bar.js')
  await flush()
  window.history.pushState({}, '', '/apps/collectives/Hub-12/Other-2')
  await flush()
  window.history.pushState({}, '', '/apps/collectives/Hub-12/Home-1')
  await flush()
  recordMetric('bar.navigate', fetchMock.mock.calls.length)
  expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1)
  expect(document.getElementById('projecthub-bar')).not.toBeNull()
})

it('requests.bar.transientError: a failed context lookup is retried once and then cached', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('network down'))
  window.history.replaceState({}, '', '/apps/collectives/Hub-12/Home-1')
  await import('./bar.js')
  await flush()
  await vi.advanceTimersByTimeAsync(1000)
  await flush()
  window.history.pushState({}, '', '/apps/collectives/Hub-12/Other-2')
  await flush()
  recordMetric("bar.transientError", fetchMock.mock.calls.length)
  expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2)
  expect(document.getElementById('projecthub-bar')).not.toBeNull()
})

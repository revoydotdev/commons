// @vitest-environment jsdom
// Request scenario for the Group options page (scripts/perf/nc-metrics.mjs reads recordMetric values).
// Mounting reads everything from initial state, so the budget is zero requests.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { recordMetric } from '../lib/testMetrics.js'

const state = {}
vi.mock('@nextcloud/initial-state', () => ({
  loadState: (app, key, fallback) => (key in state ? state[key] : fallback),
}))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p, generateOcsUrl: (p) => p }))
const axiosCalls = vi.hoisted(() => ({ n: 0 }))
vi.mock('@nextcloud/axios', () => {
  const count = () => { axiosCalls.n++; return Promise.resolve({ data: {} }) }
  return { default: { get: count, put: count, post: count, delete: count } }
})

import OptionsApp from './OptionsApp.vue'

const res = { talkToken: null, deckBoardId: null, calendarUri: null }

beforeEach(() => {
  axiosCalls.n = 0
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }))
  state.groups = [
    { id: 1, name: 'Africa Hub', category: 'hubs', notify: 'all', resources: res },
    { id: 2, name: 'Podcast WG', category: 'working-groups', notify: 'mentions', resources: res },
  ]
  state.section = 'notifications'
  document.body.innerHTML = ''
})

afterEach(() => {
  delete globalThis.fetch
  document.body.innerHTML = ''
})

it('requests.options.mount: mounting the Group options app makes no network requests', async () => {
  mount(OptionsApp, { attachTo: document.body })
  await flushPromises()
  const calls = axiosCalls.n + globalThis.fetch.mock.calls.length
  recordMetric('options.mount', calls)
  expect(calls).toBeLessThanOrEqual(0)
})

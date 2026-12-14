import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { recordMetric } from './lib/testMetrics.js'

// Counts every GET the project home makes on mount. Budgets only go down.
const h = vi.hoisted(() => ({ state: {}, get: null }))

vi.mock('@nextcloud/initial-state', () => ({
  loadState: (app, key) => h.state[key],
}))

vi.mock('@nextcloud/axios', () => ({
  default: {
    get: (...args) => h.get(...args),
    post: () => Promise.resolve({ data: {} }),
  },
}))

vi.mock('@nextcloud/router', () => ({
  generateUrl: (p) => p,
  generateOcsUrl: (p) => p,
}))

import App from './App.vue'

const base = {
  id: 7,
  name: 'Enormicom HQ',
  emoji: '🏢',
  description: '',
  pinned: false,
  members: [{ uid: 'ana', displayName: 'Alice Example' }],
  memberTotal: 1,
  tiers: { active: { members: [], total: 0 }, observers: null },
  links: {
    wiki: '/cloud/apps/collectives/Enormicom-7',
    talk: '/cloud/apps/spreed/t/abc',
    tasks: '/cloud/apps/deck/#/b/3',
    calendar: '/cloud/apps/calendar/',
    docs: '/cloud/apps/files/?dir=/Enormicom',
  },
  landingUrl: '/cloud/apps/collectives/',
  wikiHomeUrl: '/cloud/apps/collectives/Enormicom-7?ph=wiki',
}

// Fresh page load: every GET the home makes, each answered with an empty payload.
async function mountHome(myTier) {
  const urls = []
  h.get = vi.fn((url) => {
    urls.push(url)
    return Promise.resolve({ data: url.endsWith('/participation') ? { status: 'none' } : {} })
  })
  h.state = { project: { ...base, myTier }, user: { uid: 'ana', displayName: 'Alice Example' } }
  const wrapper = mount(App, { attachTo: document.body, global: { stubs: { HillChart: true } } })
  await flushPromises()
  wrapper.unmount()
  return urls
}

beforeEach(() => {
  h.get = null
})

describe('project home request budget', () => {
  it('an active member makes at most the budgeted GETs on mount', async () => {
    const urls = await mountHome('active')
    recordMetric('home.mount', urls.length)
    expect(urls.length).toBeLessThanOrEqual(2)
  })

  it('an observer makes at most the budgeted GETs on mount', async () => {
    const urls = await mountHome('observer')
    recordMetric('home.mountObserver', urls.length)
    expect(urls.length).toBeLessThanOrEqual(3)
  })
})

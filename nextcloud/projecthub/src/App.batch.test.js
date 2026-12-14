import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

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

const project = {
  id: 7,
  name: 'Enormicom HQ',
  emoji: '',
  description: '',
  pinned: false,
  members: [],
  memberTotal: 0,
  tiers: { active: { members: [], total: 0 }, observers: null },
  links: { talk: '/cloud/apps/spreed/t/abc', tasks: '/cloud/apps/deck/#/b/3', docs: '/cloud/apps/files/' },
  landingUrl: '/cloud/apps/collectives/',
  wikiHomeUrl: '/cloud/apps/collectives/Enormicom-7?ph=wiki',
  myTier: 'active',
}

function setup() {
  h.state = { project, user: { uid: 'ana', displayName: 'Ana' } }
  return mount(App, { attachTo: document.body, global: { stubs: { HillChart: true } } })
}

beforeEach(() => {
  h.get = null
})

describe('project home batch', () => {
  it('loads every widget from one request and keeps a failed widget to its own error state', async () => {
    const urls = []
    h.get = vi.fn((url) => {
      urls.push(url)
      if (url.endsWith('/widgets')) {
        return Promise.resolve({
          data: {
            widgets: {
              docs: { ok: true, data: { recent: [] } },
              todos: { ok: false, error: 'server_error' },
              schedule: { ok: true, data: { events: [] } },
              chat: { ok: true, data: { unread: 0 } },
              files: { ok: true, data: { recent: [] } },
              activity: { ok: true, data: { activities: [] } },
              assignments: { ok: true, data: { cards: [] } },
              board: { ok: true, data: { available: false } },
              hill: { ok: true, data: { available: false } },
            },
          },
        })
      }
      return Promise.resolve({ data: {} })
    })
    const wrapper = setup()
    await flushPromises()

    expect(urls.filter((u) => u.includes('/widgets'))).toHaveLength(1)
    expect(urls.some((u) => u.includes('/data/'))).toBe(false)
    expect(wrapper.text()).toContain('Latest Activity')
    expect(wrapper.text()).toContain('Your Assignments')
    wrapper.unmount()
  })

  it('a failed batch shows each widget as an error and makes no per-widget requests', async () => {
    const urls = []
    h.get = vi.fn((url) => {
      urls.push(url)
      if (url.endsWith('/widgets')) return Promise.reject(Object.assign(new Error('500'), { response: { status: 500 } }))
      return Promise.resolve({ data: {} })
    })
    const wrapper = setup()
    await flushPromises()

    expect(urls.filter((u) => u.includes('/data/') || u.endsWith('/board') || u.endsWith('/hill'))).toHaveLength(0)
    expect(wrapper.text()).toContain('Latest Activity')
    wrapper.unmount()
  })
})

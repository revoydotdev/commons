// Request-count scenarios for the To-dos kanban. Every axios call (ProjectHub endpoints and
// Deck's REST API alike) is counted; the budgets are ratchets.
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { recordMetric } from '../lib/testMetrics.js'

const h = vi.hoisted(() => ({ calls: [], handler: null }))
vi.mock('@nextcloud/initial-state', () => ({ loadState: () => ({}) }))
vi.mock('@nextcloud/router', () => ({
  generateUrl: (p) => p,
  generateRemoteUrl: (p) => `https://nc.test/remote.php/${p}`,
}))
vi.mock('@nextcloud/axios', () => ({
  default: {
    request: (cfg) => { h.calls.push(cfg); return h.handler(cfg) },
    get: (url, cfg) => { h.calls.push({ method: 'GET', url, ...cfg }); return h.handler({ method: 'GET', url }) },
    post: (url, data) => { h.calls.push({ method: 'POST', url, data }); return h.handler({ method: 'POST', url, data }) },
    put: (url, data) => { h.calls.push({ method: 'PUT', url, data }); return h.handler({ method: 'PUT', url, data }) },
    delete: (url) => { h.calls.push({ method: 'DELETE', url }); return h.handler({ method: 'DELETE', url }) },
  },
}))

import TodosView from './TodosView.vue'

const DECK = '/apps/deck/api/v1.0/boards/3'
// Four columns of five cards each.
const stacks = Array.from({ length: 4 }, (_, s) => ({
  id: s + 1,
  title: `Column ${s + 1}`,
  order: s,
  cards: Array.from({ length: 5 }, (_, c) => ({
    id: s * 10 + c + 1, stackId: s + 1, title: `Card ${s}-${c}`, order: c, type: 'plain',
    owner: { uid: 'alice' }, description: '', duedate: null, done: null, archived: false,
  })),
}))

function setup() {
  h.calls = []
  h.handler = (cfg) => {
    const u = cfg.url
    if (u.endsWith('/api/p/7/todos')) return Promise.resolve({ data: { boardId: 3, boardUrl: '/apps/deck/b/3' } })
    if (u === DECK) return Promise.resolve({ data: { id: 3, title: 'Board', permissions: { PERMISSION_EDIT: true } } })
    if (u === `${DECK}/stacks`) return Promise.resolve({ data: stacks })
    if (u.endsWith('/api/p/7/hill')) return Promise.reject({ response: { status: 404 } })
    if (u.endsWith('/p/7/data/chat')) return Promise.resolve({ data: { token: '' } })
    return Promise.resolve({ data: {} })
  }
  return mount(TodosView, { props: { projectId: 7 } })
}

describe('TodosView request budgets', () => {
  it('mount: board with 4 columns and 20 cards', async () => {
    const w = setup()
    await flushPromises()
    const n = h.calls.length
    expect(w.findAll('.ph-kcard')).toHaveLength(20)
    expect(n).toBeLessThanOrEqual(6)
    recordMetric('todos.mount', n)
  })

  it('toggleDone: one card marked done', async () => {
    const w = setup()
    await flushPromises()
    const before = h.calls.length
    await w.find('.ph-kcard input[type=checkbox]').setValue(true)
    await flushPromises()
    const n = h.calls.length - before
    expect(h.calls.filter((c) => c.method === 'PUT' && c.url.includes('/cards/')).length).toBeGreaterThanOrEqual(1)
    expect(n).toBeLessThanOrEqual(1)
    recordMetric('todos.toggleDone', n)
  })
})

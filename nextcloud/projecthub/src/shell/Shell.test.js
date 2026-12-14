// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const h = vi.hoisted(() => ({ handlers: [] }))

vi.mock('@nextcloud/axios', () => ({
  default: { interceptors: { request: { use: (fn) => { h.handlers.push(fn) } } } },
}))
vi.mock('@nextcloud/initial-state', () => ({
  loadState: () => ({ id: 7, name: 'Proj', links: {} }),
}))
vi.mock('./ProjectTabs.vue', () => ({ default: { render: () => null } }))

vi.mock('../App.vue', async () => {
  const { defineComponent, h, onMounted } = await import('vue')
  return {
    default: defineComponent({
      name: 'FakeHome',
      inheritAttrs: false,
      setup(_, { attrs }) {
        onMounted(() => { globalThis.__phCounts.home = (globalThis.__phCounts.home || 0) + 1; globalThis.__phAttrs = { ...attrs } })
        return () => h('div', { class: 'fake-home' })
      },
    }),
  }
})
vi.mock('./views.js', async () => {
  const { defineComponent, h, onMounted } = await import('vue')
  const mk = (name) => defineComponent({
    name,
    props: { projectId: Number, rest: String },
    setup() {
      onMounted(() => { globalThis.__phCounts[name] = (globalThis.__phCounts[name] || 0) + 1 })
      return () => h('div', { class: name })
    },
  })
  return {
    VIEWS: {
      files: { component: mk('files'), props: {}, refreshesOnActivate: false },
      board: { component: mk('board'), props: {}, refreshesOnActivate: true },
    },
  }
})

import Shell from './Shell.vue'

const HOME = '/apps/projecthub/p/7'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
  globalThis.__phCounts = {}
  window.history.replaceState({}, '', HOME)
})
afterEach(() => { vi.useRealTimers() })

async function setup() {
  const w = mount(Shell, { attachTo: document.body })
  await flushPromises()
  return w
}
async function nav(path) {
  window.history.pushState({}, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  await flushPromises()
}

describe('Shell view cache', () => {
  it('reuses a fresh home instance and passes it no props', async () => {
    const w = await setup()
    await nav(HOME + '/board')
    await nav(HOME)
    expect(globalThis.__phCounts.home).toBe(1)
    expect(globalThis.__phAttrs).toEqual({})
    w.unmount()
  })

  it('remounts home after STALE_MS', async () => {
    const w = await setup()
    await nav(HOME + '/board')
    vi.advanceTimersByTime(60_001)
    await nav(HOME)
    expect(globalThis.__phCounts.home).toBe(2)
    w.unmount()
  })

  it('remounts home after a write while away', async () => {
    const w = await setup()
    await nav(HOME + '/board')
    h.handlers[0]({ method: 'post' })
    await nav(HOME)
    expect(globalThis.__phCounts.home).toBe(2)
    w.unmount()
  })

  it('ignores reads while away', async () => {
    const w = await setup()
    await nav(HOME + '/board')
    h.handlers[0]({ method: 'PROPFIND' })
    await nav(HOME)
    expect(globalThis.__phCounts.home).toBe(1)
    w.unmount()
  })

  it('always reuses a self-refreshing view, even when stale', async () => {
    const w = await setup()
    await nav(HOME + '/board')
    await nav(HOME)
    h.handlers[0]({ method: 'delete' })
    vi.advanceTimersByTime(10 * 60_000)
    await nav(HOME + '/board')
    expect(globalThis.__phCounts.board).toBe(1)
    w.unmount()
  })

  it('remounts a stale non-cooperating tab view', async () => {
    const w = await setup()
    await nav(HOME + '/files')
    await nav(HOME)
    vi.advanceTimersByTime(61_000)
    await nav(HOME + '/files')
    expect(globalThis.__phCounts.files).toBe(2)
    w.unmount()
  })
})

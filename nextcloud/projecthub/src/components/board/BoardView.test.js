// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { KeepAlive, defineComponent, h as vh, ref } from 'vue'

const h = vi.hoisted(() => ({ fetchBoard: null }))
vi.mock('../../api.js', () => ({
  fetchBoard: (...a) => h.fetchBoard(...a),
  fetchPost: vi.fn(),
  createPost: vi.fn(),
}))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
vi.mock('./PostForm.vue', () => ({ default: { render: () => null } }))
vi.mock('./PostView.vue', () => ({ default: { render: () => null } }))

import BoardView from './BoardView.vue'

const author = { uid: 'a', displayName: 'Ana' }
const data = (...subjects) => ({
  available: true,
  total: subjects.length,
  posts: subjects.map((s, i) => ({ id: i + 1, subject: s, ts: 1790000000, author, comments: 0, excerpt: '' })),
})

function deferred() {
  let resolve
  const promise = new Promise((a) => { resolve = a })
  return { promise, resolve }
}

// Host toggling a KeepAlive'd BoardView on and off, like the shell does.
function host() {
  const on = ref(true)
  const Host = defineComponent({
    setup: () => () => vh(KeepAlive, null, { default: () => (on.value ? vh(BoardView, { projectId: 7, rest: '' }) : vh('div', { class: 'other' })) }),
  })
  return { on, wrapper: mount(Host) }
}

beforeEach(() => { h.fetchBoard = null })

describe('BoardView stale-while-revalidate', () => {
  it('loads once on mount', async () => {
    h.fetchBoard = vi.fn(() => Promise.resolve(data('One')))
    const { wrapper } = host()
    await flushPromises()
    expect(h.fetchBoard).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('One')
  })

  it('re-activation does one background fetch and keeps the list visible', async () => {
    const d = deferred()
    h.fetchBoard = vi.fn().mockResolvedValueOnce(data('One'))
    const { on, wrapper } = host()
    await flushPromises()
    on.value = false
    await flushPromises()
    h.fetchBoard.mockReturnValueOnce(d.promise)
    on.value = true
    await flushPromises()
    expect(h.fetchBoard).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('One')
    expect(wrapper.text()).not.toContain('Loading')
    d.resolve(data('One', 'Two'))
    await flushPromises()
    expect(wrapper.text()).toContain('Two')
  })

  it('a failed background refresh keeps the old list', async () => {
    h.fetchBoard = vi.fn().mockResolvedValueOnce(data('One'))
    const { on, wrapper } = host()
    await flushPromises()
    on.value = false
    await flushPromises()
    h.fetchBoard.mockRejectedValueOnce(new Error('boom'))
    on.value = true
    await flushPromises()
    expect(wrapper.text()).toContain('One')
    expect(wrapper.text()).not.toContain('not available')
  })

  it('a background refresh keeps older posts the reader already loaded', async () => {
    const page = (from, n, total) => ({
      available: true,
      total,
      posts: Array.from({ length: n }, (_, i) => ({ id: from - i, subject: `P${from - i}`, ts: 1790000000, author, comments: 0, excerpt: '' })),
    })
    // 70 posts, ids 70..1: page one is 70..21, "Load older posts" adds 20..1.
    h.fetchBoard = vi.fn().mockResolvedValueOnce(page(70, 50, 70)).mockResolvedValueOnce(page(20, 20, 70))
    const { on, wrapper } = host()
    await flushPromises()
    await wrapper.find('.ph-bv__morebtn').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('P1')
    on.value = false; await flushPromises()
    // A new post 71 arrived; the refreshed first page is 71..22.
    h.fetchBoard.mockResolvedValueOnce(page(71, 50, 71))
    on.value = true; await flushPromises()
    const text = wrapper.text()
    expect(text).toContain('P71')
    expect(text).toContain('P21')
    expect(text).toContain('P1')
    expect(text.match(/P21(?!\d)/g)).toHaveLength(1)
  })

  it('a late older response cannot overwrite a newer one', async () => {
    const slow = deferred()
    h.fetchBoard = vi.fn().mockResolvedValueOnce(data('One'))
    const { on, wrapper } = host()
    await flushPromises()
    on.value = false; await flushPromises()
    h.fetchBoard.mockReturnValueOnce(slow.promise)
    on.value = true; await flushPromises()
    on.value = false; await flushPromises()
    h.fetchBoard.mockResolvedValueOnce(data('Newest'))
    on.value = true; await flushPromises()
    slow.resolve(data('Older'))
    await flushPromises()
    expect(wrapper.text()).toContain('Newest')
    expect(wrapper.text()).not.toContain('Older')
  })
})

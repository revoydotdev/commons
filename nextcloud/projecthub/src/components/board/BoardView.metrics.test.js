// @vitest-environment jsdom
// Request-count scenarios for the Message Board (nc-metrics). The network boundary is
// @nextcloud/axios; api.js and the components run for real, so the counts are the requests a
// browser would send. Counts feed scripts/perf/nc-metrics.mjs via recordMetric().
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import axios from '@nextcloud/axios'
import { recordMetric } from '../../lib/testMetrics.js'
import BoardView from './BoardView.vue'

vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))

const author = { uid: 'a', displayName: 'Ana' }
const posts = Array.from({ length: 50 }, (_, i) => ({
  id: 1000 - i,
  subject: `Post ${i}`,
  ts: 1790000000 - i,
  author,
  comments: 0,
  excerpt: 'Short excerpt',
}))
const listing = { available: true, total: 50, canPost: true, posts }
const postDetail = {
  post: { id: 5, subject: 'Post 5', body: 'Hello **world**', ts: 1790000000, author, canEdit: false, commentsAllowed: true },
  comments: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  axios.get.mockImplementation(async (url) => {
    if (/\/board\/post\//.test(url)) return { data: postDetail }
    return { data: listing }
  })
  axios.post.mockImplementation(async (url, body) => ({ data: { comment: { id: 1, text: body.text, author, ts: 1790000000 } } }))
})

const requestCount = () => axios.get.mock.calls.length + axios.post.mock.calls.length + axios.request.mock.calls.length

describe('board request metrics', () => {
  it('mounts the list of 50 posts with one request', async () => {
    const wrapper = mount(BoardView, { props: { projectId: 7, rest: '' } })
    await flushPromises()
    const n = requestCount()
    recordMetric('board.mount', n)
    expect(wrapper.text()).toContain('Post 49')
    expect(n).toBeLessThanOrEqual(1)
    wrapper.unmount()
  })

  it('opening one post from the list costs one post request', async () => {
    const wrapper = mount(BoardView, { props: { projectId: 7, rest: '' } })
    await flushPromises()
    const before = requestCount()
    await wrapper.setProps({ rest: '5' })
    await flushPromises()
    const n = requestCount() - before
    recordMetric('board.openPost', n)
    expect(wrapper.text()).toContain('Post 5')
    expect(n).toBeLessThanOrEqual(1)
    wrapper.unmount()
  })

  it('three comments in one visit, then back to the list', async () => {
    const wrapper = mount(BoardView, { props: { projectId: 7, rest: '' } })
    await flushPromises()
    const before = requestCount()
    await wrapper.setProps({ rest: '5' })
    await flushPromises()
    for (const text of ['one', 'two', 'three']) {
      await wrapper.find('#ph-comment-text').setValue(text)
      await wrapper.find('form').trigger('submit')
      await flushPromises()
    }
    await wrapper.setProps({ rest: '' })
    await flushPromises()
    const n = requestCount() - before
    recordMetric('board.commentThree', n)
    expect(wrapper.text()).toContain('Post 49')
    expect(n).toBeLessThanOrEqual(5)
    wrapper.unmount()
  })

  it('a comment does not refetch the list while the post is open; the list is refreshed once on return', async () => {
    const wrapper = mount(BoardView, { props: { projectId: 7, rest: '5' } })
    await flushPromises()
    const listCalls = () => axios.get.mock.calls.filter(([url]) => !/\/board\/post\//.test(url)).length
    expect(listCalls()).toBe(1) // the mount load
    await wrapper.find('#ph-comment-text').setValue('hi')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(listCalls()).toBe(1)
    await wrapper.setProps({ rest: '' })
    await flushPromises()
    expect(listCalls()).toBe(2)
    wrapper.unmount()
  })
})

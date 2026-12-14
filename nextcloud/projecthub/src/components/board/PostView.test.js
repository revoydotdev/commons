import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const h = vi.hoisted(() => ({ fetchPost: null }))

vi.mock('../../api.js', () => ({
  fetchPost: (...args) => h.fetchPost(...args),
  createComment: vi.fn(),
  deletePost: vi.fn(),
}))

import PostView from './PostView.vue'

const author = { uid: 'ana', displayName: 'Alice Example' }

function post(body, comments = []) {
  return {
    post: { id: 3, subject: 'Kickoff', body, ts: 1790000000, author, canDelete: false, commentsAllowed: true },
    comments: comments.map((text, i) => ({ id: 100 + i, text, ts: 1790000000, author })),
  }
}

async function render(res) {
  h.fetchPost = vi.fn(() => Promise.resolve(res))
  const wrapper = mount(PostView, { props: { projectId: 7, postId: 3 }, attachTo: document.body })
  await flushPromises()
  // NcRichText is an async component (its own chunk): wait for it, or the sanitising checks
  // below would pass against an empty body.
  await vi.dynamicImportSettled()
  await flushPromises()
  expect(wrapper.find('.ph-post__body').element.children.length).toBeGreaterThan(0)
  return wrapper
}

beforeEach(() => {
  h.fetchPost = null
})

describe('PostView markdown rendering', () => {
  it('renders markdown bold in the post body as <strong>', async () => {
    const wrapper = await render(post('This is **bold** text'))
    const body = wrapper.find('.ph-post__body')
    expect(body.find('strong').exists()).toBe(true)
    expect(body.find('strong').text()).toBe('bold')
    wrapper.unmount()
  })

  it('does not emit script elements or event-handler attributes from a body payload', async () => {
    const wrapper = await render(post('Hi <script>alert(1)</script> <img src=x onerror="alert(2)">'))
    const html = wrapper.find('.ph-post__body').html()
    expect(wrapper.find('.ph-post__body script').exists()).toBe(false)
    expect(wrapper.find('.ph-post__body img[onerror]').exists()).toBe(false)
    // The payload may appear as escaped text, but never as a live tag or attribute.
    expect(html).not.toMatch(/<script|<img/i)
    expect(wrapper.find('.ph-post__body [onerror]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders comments as markdown and sanitizes their payloads the same way', async () => {
    const wrapper = await render(post('Plain body', ['A *comment* with <script>alert(3)</script>', '<img src=x onerror="alert(4)">']))
    const comments = wrapper.findAll('.ph-post__comment .ph-post__body')
    expect(comments).toHaveLength(2)
    expect(comments[0].find('em').text()).toBe('comment')
    expect(comments[0].find('script').exists()).toBe(false)
    expect(comments[1].find('img[onerror]').exists()).toBe(false)
    expect(wrapper.find('.ph-post__comment').html()).not.toMatch(/<script|<img/i)
    expect(wrapper.find('.ph-post__comment [onerror]').exists()).toBe(false)
    wrapper.unmount()
  })
})

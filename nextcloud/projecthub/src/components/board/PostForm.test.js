import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const h = vi.hoisted(() => ({ options: null, createPost: null, draft: null, saveDraft: null }))

vi.mock('../../api.js', () => ({
  fetchNotifyOptions: () => (h.options instanceof Error ? Promise.reject(h.options) : Promise.resolve(h.options)),
  createPost: (...args) => h.createPost(...args),
  fetchDraft: () => Promise.resolve(h.draft),
  saveDraft: (...args) => h.saveDraft(...args),
}))

import PostForm from './PostForm.vue'

const members = [
  { uid: 'bea', displayName: 'Bea Lin' },
  { uid: 'cyd', displayName: 'Cyd Moss' },
]

async function render(options, draft = null) {
  h.options = options
  h.draft = draft
  h.createPost = vi.fn(() => Promise.resolve({ post: { id: 5 } }))
  h.saveDraft = vi.fn((id, d) => Promise.resolve(d))
  const wrapper = mount(PostForm, { props: { projectId: 7 } })
  await flushPromises()
  await wrapper.find('#ph-post-subject').setValue('Agenda')
  return wrapper
}

describe('PostForm notify control', () => {
  it('defaults to All Active Members and sends the active audience with no picks', async () => {
    const w = await render({ members, activeCount: 3, immediateCount: 4, canNotifyEveryone: false, groupName: 'Board of Directors' })
    expect(w.text()).toContain('All Active Members (3)')
    expect(w.text()).toContain('Specific members only')
    expect(w.text()).not.toContain('Everyone in Board')
    expect(w.find('.ph-post-form__link').exists()).toBe(false)
    await w.find('form').trigger('submit')
    expect(h.createPost).toHaveBeenCalledWith(7, { subject: 'Agenda', message: '', notifyUids: [], notifyEveryone: false, audience: 'active' })
  })

  it('Specific members only opens the picker and sends just the picks', async () => {
    const w = await render({ members, activeCount: 0, immediateCount: 0, canNotifyEveryone: true, groupName: 'Board' })
    await w.find('input[value="specific"]').setValue(true)
    await w.find('input[value="specific"]').trigger('change')
    const boxes = w.findAll('.ph-post-form__people input[type="checkbox"]')
    expect(boxes).toHaveLength(2)
    await boxes[1].setValue(true)
    expect(w.find('.ph-post-form__picked').text()).toContain('Cyd Moss')
    await w.find('form').trigger('submit')
    expect(h.createPost.mock.calls[0][1]).toMatchObject({ notifyUids: ['cyd'], notifyEveryone: false, audience: 'specific' })
  })

  it('switching back to All Active Members drops the picks', async () => {
    const w = await render({ members, activeCount: 2, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' })
    await w.find('input[value="specific"]').setValue(true)
    await w.find('input[value="specific"]').trigger('change')
    await w.findAll('.ph-post-form__people input[type="checkbox"]')[0].setValue(true)
    await w.find('input[value="active"]').setValue(true)
    await w.find('form').trigger('submit')
    expect(h.createPost.mock.calls[0][1]).toMatchObject({ notifyUids: [], audience: 'active' })
  })

  it('leaves the control out when the options cannot be loaded', async () => {
    const w = await render(new Error('404'))
    expect(w.find('.ph-post-form__notify').exists()).toBe(false)
    expect(w.text()).toContain('Project members get a notification.')
  })

})

describe('PostForm draft', () => {
  it('restores a saved draft and drops picks that are no longer members', async () => {
    h.options = { members, activeCount: 1, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' }
    h.draft = { subject: 'Half-written', message: 'notes', audience: 'specific', picked: ['cyd', 'gone'] }
    h.createPost = vi.fn(() => Promise.resolve({ post: { id: 5 } }))
    h.saveDraft = vi.fn((id, d) => Promise.resolve(d))
    const w = mount(PostForm, { props: { projectId: 7 } })
    await flushPromises()
    expect(w.find('#ph-post-subject').element.value).toBe('Half-written')
    expect(w.find('input[value="specific"]').element.checked).toBe(true)
    expect(w.find('.ph-post-form__picked').text()).toContain('Cyd Moss')
    expect(w.text()).toContain('Draft saved')
    await w.find('form').trigger('submit')
    expect(h.createPost.mock.calls[0][1]).toMatchObject({ subject: 'Half-written', notifyUids: ['cyd'], audience: 'specific' })
  })

  it('saves a draft shortly after typing', async () => {
    vi.useFakeTimers()
    try {
      await render({ members, activeCount: 1, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' })
      await vi.advanceTimersByTimeAsync(1500)
      expect(h.saveDraft).toHaveBeenCalledWith(7, expect.objectContaining({ subject: 'Agenda', audience: 'active' }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not save a draft after the post goes out', async () => {
    vi.useFakeTimers()
    try {
      const w = await render({ members, activeCount: 1, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' })
      await w.find('form').trigger('submit')
      await vi.advanceTimersByTimeAsync(2000)
      w.unmount()
      expect(h.saveDraft).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
  it('waits for an in-flight draft save before posting, so it cannot land after the post', async () => {
    const w = await render({ members, activeCount: 1, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' })
    const order = []
    let release
    h.saveDraft = vi.fn(() => new Promise((r) => { release = () => { order.push('save-landed'); r({}) } }))
    h.createPost = vi.fn(() => { order.push('post'); return Promise.resolve({ post: { id: 5 } }) })
    await w.find('#ph-post-message').setValue('more')
    w.vm.$.setupState.persistDraft()
    await flushPromises()
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.createPost).not.toHaveBeenCalled()
    release()
    await flushPromises()
    expect(order).toEqual(['save-landed', 'post'])
  })

  it('keeps the draft when the post fails and saves what was typed meanwhile', async () => {
    const w = await render({ members, activeCount: 1, immediateCount: 0, canNotifyEveryone: false, groupName: 'Board' })
    h.createPost = vi.fn(() => Promise.reject({ response: { data: { error: 'message_too_long' } } }))
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.text()).toContain('The message is too long.')
    expect(h.saveDraft).toHaveBeenCalledWith(7, expect.objectContaining({ subject: 'Agenda' }))
  })

  it('keeps picks when the member list could not be loaded', async () => {
    vi.useFakeTimers()
    try {
      h.options = new Error('404')
      h.draft = { subject: 'S', message: '', audience: 'specific', picked: ['cyd'] }
      h.saveDraft = vi.fn((id, d) => Promise.resolve(d))
      const w = mount(PostForm, { props: { projectId: 7 } })
      await flushPromises()
      await w.find('#ph-post-message').setValue('x')
      await vi.advanceTimersByTimeAsync(1500)
      expect(h.saveDraft).toHaveBeenCalledWith(7, expect.objectContaining({ audience: 'specific', picked: ['cyd'] }))
    } finally {
      vi.useRealTimers()
    }
  })
})

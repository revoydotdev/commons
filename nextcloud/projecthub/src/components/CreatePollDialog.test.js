import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const h = vi.hoisted(() => ({ post: null }))

vi.mock('@nextcloud/axios', () => ({
  default: { post: (...args) => h.post(...args) },
}))
vi.mock('@nextcloud/router', () => ({
  generateOcsUrl: (p, params = {}) => '/ocs/v2.php/' + p.replace('{token}', params.token),
}))

import CreatePollDialog from './CreatePollDialog.vue'

function mountDialog(props = {}) {
  return mount(CreatePollDialog, {
    props: { token: 'abc123', talkUrl: '/cloud/call/abc123', ...props },
    attachTo: document.body,
  })
}

async function fill(w, question, options) {
  await w.find('#ph-cpd-question').setValue(question)
  while (w.findAll('.ph-cpd__option input').length < options.length) {
    await w.find('.ph-cpd__add').trigger('click')
  }
  const inputs = w.findAll('.ph-cpd__option input')
  for (let i = 0; i < options.length; i++) await inputs[i].setValue(options[i])
}

const submitBtn = (w) => w.find('button[type="submit"]')

describe('CreatePollDialog', () => {
  beforeEach(() => {
    h.post = vi.fn(() => Promise.resolve({ data: { ocs: { data: { id: 1 } } } }))
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('is a labelled modal dialog starting with two options', () => {
    const w = mountDialog()
    const dlg = w.find('[role="dialog"]')
    expect(dlg.attributes('aria-modal')).toBe('true')
    expect(w.find(`#${dlg.attributes('aria-labelledby')}`).text()).toBe('Create Poll')
    expect(w.findAll('.ph-cpd__option')).toHaveLength(2)
    expect(w.find('.ph-cpd__remove').exists()).toBe(false)
    w.unmount()
  })

  it('needs a question and two distinct non-blank options before posting', async () => {
    const w = mountDialog()
    expect(submitBtn(w).attributes('disabled')).toBeDefined()
    await fill(w, 'Lunch?', ['Pizza', '  '])
    expect(submitBtn(w).attributes('disabled')).toBeDefined()
    await fill(w, 'Lunch?', ['Pizza', 'pizza'])
    expect(w.text()).toContain('Each option must be different.')
    expect(submitBtn(w).attributes('disabled')).toBeDefined()
    await fill(w, 'Lunch?', ['Pizza', 'Tacos'])
    expect(submitBtn(w).attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('posts a single-choice public poll to the project room by default', async () => {
    const w = mountDialog()
    await fill(w, '  Lunch?  ', ['Pizza', 'Tacos', ''])
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.post).toHaveBeenCalledWith('/ocs/v2.php/apps/spreed/api/v1/poll/abc123', {
      question: 'Lunch?',
      options: ['Pizza', 'Tacos'],
      resultMode: 0,
      maxVotes: 1,
    })
    expect(w.find('[role="status"]').text()).toContain('Poll posted')
    expect(w.find('a[href="/cloud/call/abc123"]').text()).toBe('Open in Talk')
    expect(w.emitted('created')).toHaveLength(1)
    w.unmount()
  })

  it('maps the multiple-choice and hidden-results toggles to Talk fields', async () => {
    const w = mountDialog()
    await fill(w, 'Which days?', ['Mon', 'Tue'])
    const [multi, hidden] = w.findAll('input[type="checkbox"]')
    await multi.setValue(true)
    await hidden.setValue(true)
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.post.mock.calls[0][1]).toMatchObject({ resultMode: 1, maxVotes: 0 })
    w.unmount()
  })

  it('adds and removes options within bounds', async () => {
    const w = mountDialog()
    await w.find('.ph-cpd__add').trigger('click')
    expect(w.findAll('.ph-cpd__option')).toHaveLength(3)
    await w.findAll('.ph-cpd__remove')[0].trigger('click')
    expect(w.findAll('.ph-cpd__option')).toHaveLength(2)
    expect(w.find('.ph-cpd__remove').exists()).toBe(false)
    for (let i = 0; i < 30; i++) {
      const add = w.find('.ph-cpd__add')
      if (!add.exists()) break
      await add.trigger('click')
    }
    expect(w.findAll('.ph-cpd__option')).toHaveLength(20)
    w.unmount()
  })

  it('explains a permission failure and keeps the form', async () => {
    h.post = vi.fn(() => Promise.reject({ response: { status: 403 } }))
    const w = mountDialog()
    await fill(w, 'Lunch?', ['Pizza', 'Tacos'])
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toContain('not a member')
    expect(w.find('#ph-cpd-question').element.value).toBe('Lunch?')
    w.unmount()
  })

  it('closes on Escape', async () => {
    const w = mountDialog()
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('wraps Tab inside the dialog from the body', async () => {
    const w = mountDialog()
    await flushPromises()
    const press = (shift) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }))
    const stops = [...w.element.querySelectorAll('input, button, a[href]')].filter((n) => !n.disabled)
    stops[stops.length - 1].focus()
    press(false)
    expect(document.activeElement).toBe(stops[0])
    press(true)
    expect(document.activeElement).toBe(stops[stops.length - 1])
    w.unmount()
  })

  it('ignores Escape while the poll is being posted', async () => {
    let finish
    h.post = vi.fn(() => new Promise((r) => { finish = r }))
    const w = mountDialog()
    await fill(w, 'Lunch?', ['Pizza', 'Tacos'])
    await w.find('form').trigger('submit')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toBeUndefined()
    finish({ data: { ocs: { data: { id: 1 } } } })
    await flushPromises()
    w.unmount()
  })
})

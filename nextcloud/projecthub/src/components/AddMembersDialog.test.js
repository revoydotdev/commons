import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('../api.js', () => ({
  fetchMemberCandidates: vi.fn(),
  addMembers: vi.fn(),
}))

import { fetchMemberCandidates, addMembers } from '../api.js'
import AddMembersDialog from './AddMembersDialog.vue'

const ada = { uid: 'ada', displayName: 'Ada Lovelace' }
const bob = { uid: 'bob', displayName: 'Bob Builder' }

function mountDialog() {
  return mount(AddMembersDialog, { props: { projectId: 7 }, attachTo: document.body })
}

describe('AddMembersDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fetchMemberCandidates.mockReset()
    addMembers.mockReset()
    fetchMemberCandidates.mockResolvedValue({ group: 'proj-x', users: [ada, bob] })
  })
  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('is a modal dialog with a labelled title and lists candidates', async () => {
    const w = mountDialog()
    await flushPromises()
    const dlg = w.find('[role="dialog"]')
    expect(dlg.attributes('aria-modal')).toBe('true')
    expect(w.find(`#${dlg.attributes('aria-labelledby')}`).text()).toBe('Add New Members')
    expect(w.findAll('input[type="checkbox"]')).toHaveLength(2)
    expect(w.text()).toContain('Ada Lovelace')
    expect(w.text()).toContain('bob')
    w.unmount()
  })

  it('closes on Escape', async () => {
    const w = mountDialog()
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('debounces search and calls the candidates API with the query', async () => {
    const w = mountDialog()
    await flushPromises()
    expect(fetchMemberCandidates).toHaveBeenCalledTimes(1)
    await w.find('#ph-amd-search').setValue('ad')
    vi.advanceTimersByTime(299)
    expect(fetchMemberCandidates).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(fetchMemberCandidates).toHaveBeenLastCalledWith(7, 'ad')
    w.unmount()
  })

  it('shows the empty state when no users match', async () => {
    fetchMemberCandidates.mockResolvedValueOnce({ group: 'proj-x', users: [] })
    const w = mountDialog()
    await flushPromises()
    expect(w.text()).toContain('No matching users')
    w.unmount()
  })

  it('selects users, posts the uids on Add and emits the refreshed list', async () => {
    addMembers.mockResolvedValueOnce({
      results: [{ uid: 'ada', ok: true }],
      members: [{ uid: 'ada', displayName: 'Ada Lovelace' }],
      memberTotal: 4,
    })
    const w = mountDialog()
    await flushPromises()
    const addBtn = w.findAll('button').find((b) => b.text() === 'Add')
    expect(addBtn.attributes('disabled')).toBeDefined()

    await w.findAll('input[type="checkbox"]')[0].setValue(true)
    expect(w.find('.ph-amd__chips').text()).toContain('Ada Lovelace')
    expect(addBtn.attributes('disabled')).toBeUndefined()

    await addBtn.trigger('click')
    await flushPromises()
    expect(addMembers).toHaveBeenCalledWith(7, ['ada'])
    expect(w.emitted('members-changed')[0][0]).toEqual({
      members: [{ uid: 'ada', displayName: 'Ada Lovelace' }],
      memberTotal: 4,
    })
    expect(w.find('[role="status"]').text()).toContain('Added 1 member')
    w.unmount()
  })

  it('keeps failed users selected and reports the error', async () => {
    addMembers.mockResolvedValueOnce({
      results: [
        { uid: 'ada', ok: true },
        { uid: 'bob', ok: false, error: 'Not a Nextcloud user' },
      ],
      members: [],
      memberTotal: 1,
    })
    const w = mountDialog()
    await flushPromises()
    for (const cb of w.findAll('input[type="checkbox"]')) await cb.setValue(true)
    await w.findAll('button').find((b) => b.text() === 'Add').trigger('click')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toContain('Bob Builder (Not a Nextcloud user)')
    const chips = w.findAll('.ph-amd__chip > span:first-child').map((c) => c.text())
    expect(chips).toEqual(['Bob Builder'])
    w.unmount()
  })

  it('closes on Escape pressed on the body, focuses the heading and wraps Tab', async () => {
    const w = mountDialog()
    await flushPromises()
    expect(document.activeElement).toBe(w.find('#ph-amd-title').element)
    const press = (shift) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }))
    const stops = [...w.element.querySelectorAll('input, button')].filter((n) => !n.disabled)
    stops[stops.length - 1].focus()
    press(false)
    expect(document.activeElement).toBe(stops[0])
    press(true)
    expect(document.activeElement).toBe(stops[stops.length - 1])
    document.body.focus()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('ignores Escape while the add is in flight', async () => {
    let finish
    addMembers.mockReturnValueOnce(new Promise((r) => { finish = r }))
    const w = mountDialog()
    await flushPromises()
    await w.findAll('input[type="checkbox"]')[0].setValue(true)
    await w.findAll('button').find((b) => b.text() === 'Add').trigger('click')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toBeUndefined()
    finish({ results: [{ uid: 'ada', ok: true }], members: [], memberTotal: 1 })
    await flushPromises()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })
})

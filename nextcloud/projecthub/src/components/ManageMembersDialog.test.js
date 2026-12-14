import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('../api.js', () => ({
  fetchProjectMembers: vi.fn(),
  removeMembers: vi.fn(),
}))

import { fetchProjectMembers, removeMembers } from '../api.js'
import ManageMembersDialog from './ManageMembersDialog.vue'

const me = { uid: 'root', displayName: 'Root Admin' }
const ada = { uid: 'ada', displayName: 'Ada Lovelace' }
const bob = { uid: 'bob', displayName: 'Bob Builder' }

async function open() {
  const w = mount(ManageMembersDialog, { props: { projectId: 7 }, attachTo: document.body })
  await flushPromises()
  return w
}
const removeBtns = (w) => w.findAll('button').filter((b) => b.text() === 'Remove')

describe('ManageMembersDialog', () => {
  beforeEach(() => {
    fetchProjectMembers.mockReset()
    removeMembers.mockReset()
    fetchProjectMembers.mockResolvedValue({ group: 'proj-x', self: 'root', members: [me, ada, bob] })
  })
  afterEach(() => { document.body.innerHTML = '' })

  it('is a labelled modal listing members, with no Remove on the acting admin', async () => {
    const w = await open()
    const dlg = w.find('[role="dialog"]')
    expect(dlg.attributes('aria-modal')).toBe('true')
    expect(w.find(`#${dlg.attributes('aria-labelledby')}`).text()).toBe('Manage Members')
    expect(w.text()).toContain('Ada Lovelace')
    expect(w.text()).toContain('(you)')
    expect(removeBtns(w)).toHaveLength(2)
    w.unmount()
  })

  it('asks for confirmation and does not call the API until confirmed', async () => {
    const w = await open()
    await removeBtns(w)[0].trigger('click')
    expect(w.text()).toContain('Remove Ada Lovelace from this project?')
    expect(removeMembers).not.toHaveBeenCalled()
    await w.findAll('button').find((b) => b.text() === 'Keep').trigger('click')
    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
    expect(removeMembers).not.toHaveBeenCalled()
    w.unmount()
  })

  it('removes after confirming, refreshes the list and notifies the parent', async () => {
    removeMembers.mockResolvedValue({
      results: [{ uid: 'ada', ok: true, removed: true }],
      members: [me, bob], headerMembers: [me, bob], memberTotal: 2,
    })
    const w = await open()
    await removeBtns(w)[0].trigger('click')
    await w.findAll('button').find((b) => b.text() === 'Remove member').trigger('click')
    await flushPromises()
    expect(removeMembers).toHaveBeenCalledWith(7, ['ada'])
    expect(w.find('ul').text()).not.toContain('Ada Lovelace')
    expect(w.text()).toContain('Removed Ada Lovelace.')
    expect(w.emitted('members-changed')[0][0]).toEqual({ members: [me, bob], memberTotal: 2 })
    w.unmount()
  })

  it('shows a per-user failure and keeps the member', async () => {
    removeMembers.mockResolvedValue({ results: [{ uid: 'ada', ok: false, error: 'protected account' }], members: [me, ada, bob] })
    const w = await open()
    await removeBtns(w)[0].trigger('click')
    await w.findAll('button').find((b) => b.text() === 'Remove member').trigger('click')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toContain('Ada Lovelace')
    expect(w.find('[role="alert"]').text()).toContain('protected account')
    expect(w.emitted('members-changed')).toBeUndefined()
    w.unmount()
  })

  it('shows the server error text when the whole request is refused', async () => {
    removeMembers.mockRejectedValue({ response: { status: 409, data: { error: 'A project must keep at least one member.' } } })
    const w = await open()
    await removeBtns(w)[0].trigger('click')
    await w.findAll('button').find((b) => b.text() === 'Remove member').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('A project must keep at least one member.')
    w.unmount()
  })

  it('offers no Remove when only one member is left', async () => {
    fetchProjectMembers.mockResolvedValue({ group: 'proj-x', self: 'someone-else', members: [ada] })
    const w = await open()
    expect(removeBtns(w)).toHaveLength(0)
    expect(w.text()).toContain('at least one member')
    w.unmount()
  })

  it('closes on Escape', async () => {
    const w = await open()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('Escape on the body cancels the confirmation first, then closes', async () => {
    const w = await open()
    const key = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await removeBtns(w)[0].trigger('click')
    expect(w.find('[role="alertdialog"]').exists()).toBe(true)
    key()
    await flushPromises()
    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
    expect(w.emitted('close')).toBeUndefined()
    key()
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('wraps Tab and ignores Escape while a removal is in flight', async () => {
    let finish
    removeMembers.mockReturnValueOnce(new Promise((r) => { finish = r }))
    const w = await open()
    const press = (shift) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }))
    const stops = () => [...w.element.querySelectorAll('button')].filter((n) => !n.disabled)
    stops()[stops().length - 1].focus()
    press(false)
    expect(document.activeElement).toBe(stops()[0])
    press(true)
    expect(document.activeElement).toBe(stops()[stops().length - 1])
    await removeBtns(w)[0].trigger('click')
    await w.findAll('button').find((b) => b.text() === 'Remove member').trigger('click')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toBeUndefined()
    finish({ results: [{ uid: 'ada', ok: true, removed: true }], members: [me, bob], headerMembers: [me, bob], memberTotal: 2 })
    await flushPromises()
    w.unmount()
  })
})

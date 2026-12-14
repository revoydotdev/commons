import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
vi.mock('@nextcloud/initial-state', () => ({ loadState: () => ({}) }))
vi.mock('../api.js', () => ({
  fetchHill: vi.fn().mockResolvedValue(null),
  fetchTodosRef: vi.fn().mockResolvedValue({ boardId: 1, boardUrl: '/b' }),
  fetchWidget: vi.fn().mockResolvedValue({}),
  deleteColumn: vi.fn().mockResolvedValue({}),
  renameColumn: vi.fn(), reorderColumn: vi.fn(), createColumn: vi.fn(),
}))
vi.mock('../lib/crosslinks.js', () => ({ postCardToChat: vi.fn() }))
vi.mock('./deckApi.js', () => ({
  getBoard: vi.fn(), getStacks: vi.fn(), updateCard: vi.fn(), moveCard: vi.fn(), deleteCard: vi.fn(),
  assignUser: vi.fn(), unassignUser: vi.fn(), createCard: vi.fn(), createStack: vi.fn(), updateStack: vi.fn(), deleteStack: vi.fn(),
}))

import * as deck from './deckApi.js'
import * as hub from '../api.js'
import { postCardToChat } from '../lib/crosslinks.js'
import HillChart from '../components/hill/HillChart.vue'
import CardDialog from './CardDialog.vue'
import TodosView from './TodosView.vue'

const read = (f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')
const card = { id: 5, title: 'Task', stackId: 1, description: '', assignedUsers: [] }
const cols = [{ id: 1, title: 'Todo', cards: [card] }]
const key = (k) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))

let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('CardDialog closes on every exit path', () => {
  const dlg = () => mount(CardDialog, { props: { card, columns: cols, canEdit: true }, attachTo: document.body })

  it('Delete asks once more before it fires', async () => {
    wrapper = dlg()
    const btn = wrapper.find('.ph-kdlg__btn--danger')
    expect(btn.text()).toBe('Delete')
    await btn.trigger('click')
    expect(wrapper.emitted('delete')).toBeUndefined()
    expect(btn.text()).toBe('Click again to delete')
    await btn.trigger('click')
    expect(wrapper.emitted('delete')).toHaveLength(1)
  })

  it('Escape closes even when focus is on <body>', async () => {
    wrapper = dlg()
    await flushPromises()
    document.activeElement?.blur()
    key('Escape')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
  it('Cancel closes', async () => {
    wrapper = dlg()
    await wrapper.findAll('button').find((b) => b.text() === 'Cancel').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
  it('a click that starts and ends on the scrim closes; one dragged in from the form does not', async () => {
    wrapper = dlg()
    const scrim = wrapper.find('.ph-kdlg__scrim')
    await scrim.trigger('mousedown')
    await scrim.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    await wrapper.find('textarea').trigger('mousedown')
    await scrim.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
  it('navigating away (hashchange) closes', () => {
    wrapper = dlg()
    window.dispatchEvent(new Event('hashchange'))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
  it('removes its document listeners on unmount', () => {
    wrapper = dlg()
    const w = wrapper
    wrapper.unmount()
    wrapper = null
    key('Escape')
    expect(w.emitted('close')).toBeUndefined()
  })
})

describe('TodosView editor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    deck.getBoard.mockResolvedValue({ permissions: { PERMISSION_EDIT: true }, users: [] })
    deck.getStacks.mockResolvedValue([{ id: 1, title: 'Todo', cards: [{ ...card }] }])
  })
  const open = async () => {
    wrapper = mount(TodosView, { props: { projectId: 1 }, attachTo: document.body, global: { stubs: { HillChart: true } } })
    await flushPromises()
    await wrapper.find('.ph-kcard__title').trigger('click')
    expect(document.querySelector('.ph-kdlg')).not.toBeNull()
  }
  const submit = async () => {
    document.querySelector('.ph-kdlg').dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
  }
  it('keeps the editor open with the typed edits after a failed save, and says what failed', async () => {
    deck.updateCard.mockRejectedValue({ response: { status: 500 } })
    await open()
    document.querySelector('#ph-kdlg-name').value = 'Renamed'
    document.querySelector('#ph-kdlg-name').dispatchEvent(new Event('input'))
    await submit()
    expect(document.querySelector('.ph-kdlg')).not.toBeNull()
    expect(document.querySelector('#ph-kdlg-name').value).toBe('Renamed')
    expect(document.querySelector('.ph-kdlg__error').textContent).toBe('Could not save the title and details. Try again.')
    expect(document.querySelector('.ph-kdlg__btn--primary').disabled).toBe(false)
  })
  it('names what already saved when a later step fails, and a retry diffs against the reloaded card', async () => {
    deck.updateCard.mockResolvedValue({})
    deck.getStacks.mockResolvedValue([
      { id: 1, title: 'Todo', cards: [{ ...card }] },
      { id: 2, title: 'Done', cards: [] },
    ])
    deck.moveCard.mockRejectedValueOnce({ response: { status: 500 } })
    await open()
    // The move timed out client-side but landed in Deck, so the reload shows it in Done.
    deck.getStacks.mockResolvedValue([
      { id: 1, title: 'Todo', cards: [] },
      { id: 2, title: 'Done', cards: [{ ...card, stackId: 2 }] },
    ])
    const sel = document.querySelector('#ph-kdlg-col')
    sel.value = '2'
    sel.dispatchEvent(new Event('change'))
    await submit()
    expect(document.querySelector('.ph-kdlg')).not.toBeNull()
    expect(document.querySelector('.ph-kdlg__error').textContent)
      .toBe('Saved the title and details, but could not move it to Done. Try again.')
    // The retry compares against the reloaded card, which is already in Done.
    deck.moveCard.mockClear()
    await submit()
    expect(deck.moveCard).not.toHaveBeenCalled()
    expect(document.querySelector('.ph-kdlg')).toBeNull()
  })
  it('reports a failed assignment separately and keeps the permission message for a 403', async () => {
    deck.updateCard.mockResolvedValue({})
    deck.getBoard.mockResolvedValue({ permissions: { PERMISSION_EDIT: true }, users: [{ uid: 'ada', displayname: 'Ada' }] })
    deck.assignUser.mockRejectedValueOnce({ response: { status: 500 } })
    await open()
    const box = document.querySelector('.ph-kdlg__people input')
    box.checked = true
    box.dispatchEvent(new Event('change'))
    await submit()
    expect(document.querySelector('.ph-kdlg__error').textContent)
      .toBe('Saved the title and details, but could not change who is assigned. Try again.')
    deck.updateCard.mockRejectedValueOnce({ response: { status: 403 } })
    await submit()
    expect(document.querySelector('.ph-kdlg__error').textContent).toContain('do not have permission')
  })
  it('disables Save and ignores Escape while the card is saving', async () => {
    let finish
    deck.updateCard.mockReturnValue(new Promise((r) => { finish = r }))
    await open()
    document.querySelector('.ph-kdlg').dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(document.querySelector('.ph-kdlg__btn--primary').disabled).toBe(true)
    key('Escape')
    await flushPromises()
    expect(document.querySelector('.ph-kdlg')).not.toBeNull()
    document.querySelector('.ph-kdlg').dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(deck.updateCard).toHaveBeenCalledTimes(1)
    finish({})
    await flushPromises()
    expect(document.querySelector('.ph-kdlg')).toBeNull()
  })
  it('closes after a successful save', async () => {
    deck.updateCard.mockResolvedValue({})
    await open()
    await submit()
    expect(document.querySelector('.ph-kdlg')).toBeNull()
  })
  it('closes on Escape', async () => {
    await open()
    key('Escape')
    await flushPromises()
    expect(document.querySelector('.ph-kdlg')).toBeNull()
  })
})

describe('TodosView guards', () => {
  const mountView = async () => {
    wrapper = mount(TodosView, { props: { projectId: 1 }, attachTo: document.body, global: { stubs: { HillChart: true } } })
    await flushPromises()
  }
  beforeEach(() => {
    vi.clearAllMocks()
    deck.getBoard.mockResolvedValue({ permissions: { PERMISSION_EDIT: true }, users: [] })
    deck.getStacks.mockResolvedValue([{ id: 1, title: 'Todo', cards: [{ ...card }] }, { id: 2, title: 'Done', cards: [] }])
  })

  it('a second toggle of the same card while its PUT is pending is ignored', async () => {
    let finish
    deck.updateCard.mockReturnValue(new Promise((r) => { finish = r }))
    await mountView()
    const box = wrapper.find('.ph-kcard__check input')
    await box.trigger('change')
    await box.trigger('change')
    expect(deck.updateCard).toHaveBeenCalledTimes(1)
    finish({})
    await flushPromises()
    await box.trigger('change')
    expect(deck.updateCard).toHaveBeenCalledTimes(2)
  })

  it('Discuss posts once while a post is in flight, and again after a failure', async () => {
    let fail
    postCardToChat.mockReturnValueOnce(new Promise((_, rej) => { fail = rej }))
    postCardToChat.mockReturnValue(new Promise(() => {}))
    vi.mocked(hub.fetchHill).mockResolvedValueOnce({ available: true })
    await mountView()
    const hill = wrapper.findComponent(HillChart)
    hill.vm.$emit('discuss', { url: '/c/1' })
    hill.vm.$emit('discuss', { url: '/c/1' })
    expect(postCardToChat).toHaveBeenCalledTimes(1)
    fail(new Error('x'))
    await flushPromises()
    expect(wrapper.text()).toContain('Could not post to the chat.')
    hill.vm.$emit('discuss', { url: '/c/1' })
    expect(postCardToChat).toHaveBeenCalledTimes(2)
  })

  it('column delete confirm focuses Cancel, traps Tab, closes on Escape and returns focus to the column menu', async () => {
    await mountView()
    const menuBtn = wrapper.find('.ph-kcol__menubtn')
    menuBtn.element.focus()
    await menuBtn.trigger('click')
    await flushPromises()
    const del = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Delete column'))
    del.click()
    await flushPromises()
    const dlg = document.querySelector('[role="alertdialog"]')
    expect(dlg).not.toBeNull()
    const cancel = [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    expect(document.activeElement).toBe(cancel)
    const stops = [...dlg.querySelectorAll('input, select, button')].filter((n) => !n.disabled)
    stops[stops.length - 1].focus()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(stops[0])
    key('Escape')
    await flushPromises()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    await new Promise((r) => setTimeout(r, 5))
    expect(document.activeElement).toBe(menuBtn.element)
  })
})

describe('column options (kebab) menu is never clipped', () => {
  const css = read('./KanbanColumn.vue')
  const rule = (sel) => css.match(new RegExp(`${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] || ''
  it('the board scrolls sideways (which clips overflow-y), so the list must not be absolutely positioned inside it', () => {
    expect(read('./TodosView.vue')).toMatch(/\.ph-todos__board\s*\{[^}]*overflow-x:\s*auto/)
    expect(rule('.ph-kcol__list')).toMatch(/position:\s*fixed/)
    expect(rule('.ph-kcol__list')).not.toMatch(/position:\s*absolute/)
  })
  it('the column and header do not hide overflow', () => {
    expect(rule('.ph-kcol')).not.toMatch(/overflow:\s*hidden/)
    expect(rule('.ph-kcol__head')).not.toMatch(/overflow:\s*hidden/)
  })
  it('the trigger has a fixed line-height and a 36px+ hit area', () => {
    expect(css).toMatch(/\.ph-kcol__menubtn,[^{]*\{[^}]*min-height:\s*36px[^}]*line-height:\s*1/)
  })
})

import { describe, expect, it, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import KanbanColumn from './KanbanColumn.vue'

const column = { id: 3, title: 'Todo', cards: [] }
const mountCol = () => mount(KanbanColumn, {
  props: { column, index: 0, count: 2, canEdit: true, canManage: true },
  attachTo: document.body,
})

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

// Listeners added and never removed (matched by handler), for one event type.
const leaked = (add, remove, type) => add.mock.calls
  .filter((c) => c[0] === type)
  .filter((c) => !remove.mock.calls.some((r) => r[0] === type && r[1] === c[1]))
  .length

describe('KanbanColumn options menu listeners', () => {
  it('closes on a document Escape', async () => {
    const w = mountCol()
    await w.find('.ph-kcol__menubtn').trigger('click')
    await flushPromises()
    expect(w.find('.ph-kcol__list').exists()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(w.find('.ph-kcol__list').exists()).toBe(false)
    w.unmount()
  })

  it('leaves no listener behind when the menu closes during the placement tick', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const w = mountCol()
    const btn = w.find('.ph-kcol__menubtn')
    btn.trigger('click') // not awaited: the watcher is still inside its nextTick
    btn.trigger('click')
    await flushPromises()
    expect(leaked(add, remove, 'keydown')).toBe(0)
    expect(leaked(add, remove, 'pointerdown')).toBe(0)
    w.unmount()
  })

  it('leaves no listener behind when unmounted during the placement tick', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const w = mountCol()
    w.find('.ph-kcol__menubtn').trigger('click')
    await nextTick() // the watcher ran and is now waiting on its own nextTick
    w.unmount()
    await flushPromises()
    expect(leaked(add, remove, 'keydown')).toBe(0)
    expect(leaked(add, remove, 'pointerdown')).toBe(0)
  })
})

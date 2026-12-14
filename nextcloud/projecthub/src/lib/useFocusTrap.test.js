import { describe, it, expect, vi, afterEach } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { focusables, useFocusTrap } from './useFocusTrap.js'

const key = (target, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}

// A dialog shown with v-if inside a bigger view, the way FileExplorer and TodosView use it.
function harness({ buttons = ['A', 'B', 'C'], onEscape = vi.fn(), opts = {} } = {}) {
  const open = ref(false)
  const C = defineComponent({
    setup() {
      const root = ref(null)
      useFocusTrap(root, { onEscape, ...opts })
      return () => h('div', [
        h('button', { id: 'opener' }, 'open'),
        open.value
          ? h('div', { ref: root, id: 'dlg', tabindex: '-1' }, buttons.map((b) => h('button', { id: b }, b)))
          : null,
      ])
    },
  })
  const w = mount(C, { attachTo: document.body })
  return { w, open, onEscape }
}

afterEach(() => { document.body.innerHTML = '' })

describe('useFocusTrap', () => {
  it('focuses the first stop on open and returns focus to the opener on close', async () => {
    const { w, open } = harness()
    document.getElementById('opener').focus()
    open.value = true
    await nextTick()
    expect(document.activeElement.id).toBe('A')
    open.value = false
    await nextTick()
    await nextTick()
    expect(document.activeElement.id).toBe('opener')
    w.unmount()
  })

  it('Tab and Shift+Tab wrap inside the dialog', async () => {
    const { w, open } = harness()
    open.value = true
    await nextTick()
    document.getElementById('C').focus()
    key(document.activeElement, 'Tab')
    expect(document.activeElement.id).toBe('A')
    key(document.activeElement, 'Tab', { shiftKey: true })
    expect(document.activeElement.id).toBe('C')
    // Focus lost to <body> comes back in.
    document.activeElement.blur()
    key(document.body, 'Tab')
    expect(document.activeElement.id).toBe('A')
    w.unmount()
  })

  it('Tab with nothing focusable stays in the dialog', async () => {
    const { w, open } = harness({ buttons: [] })
    open.value = true
    await nextTick()
    expect(document.activeElement.id).toBe('dlg')
    const e = key(document.activeElement, 'Tab')
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement.id).toBe('dlg')
    w.unmount()
  })

  it('Escape closes from inside and from <body>, and does not reach document handlers', async () => {
    const { w, open, onEscape } = harness()
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    open.value = true
    await nextTick()
    key(document.getElementById('B'), 'Escape')
    expect(onEscape).toHaveBeenCalledTimes(1)
    document.activeElement.blur()
    key(document.body, 'Escape')
    expect(onEscape).toHaveBeenCalledTimes(2)
    expect(outside).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outside)
    w.unmount()
  })

  it('an Escape a child already handled does not close the dialog', async () => {
    const { w, open, onEscape } = harness()
    open.value = true
    await nextTick()
    const b = document.getElementById('B')
    b.addEventListener('keydown', (e) => e.preventDefault())
    key(b, 'Escape')
    expect(onEscape).not.toHaveBeenCalled()
    w.unmount()
  })

  it('only the innermost open trap acts, and listeners go away on unmount', async () => {
    const outer = harness()
    outer.open.value = true
    await nextTick()
    const inner = harness({ buttons: ['X', 'Y'] })
    inner.open.value = true
    await nextTick()
    key(document.body, 'Escape')
    expect(inner.onEscape).toHaveBeenCalledTimes(1)
    expect(outer.onEscape).not.toHaveBeenCalled()
    inner.w.unmount()
    key(document.body, 'Escape')
    expect(outer.onEscape).toHaveBeenCalledTimes(1)
    outer.w.unmount()
    key(document.body, 'Escape')
    expect(outer.onEscape).toHaveBeenCalledTimes(1)
  })

  it('honours initialFocus and a custom restoreFocus', async () => {
    const restore = vi.fn()
    const { w, open } = harness({ opts: { initialFocus: () => document.getElementById('B'), restoreFocus: restore } })
    document.getElementById('opener').focus()
    open.value = true
    await nextTick()
    expect(document.activeElement.id).toBe('B')
    open.value = false
    await nextTick()
    expect(restore).toHaveBeenCalledWith(document.getElementById('opener'))
    w.unmount()
  })

  it('skips disabled and hidden controls and treats a radio group as one stop', () => {
    document.body.innerHTML = `<div id="r">
      <button disabled>no</button><div hidden><button>hidden</button></div>
      <input type="radio" name="k" value="1"><input type="radio" name="k" value="2" checked>
      <input type="hidden"><a href="#">link</a><span tabindex="-1">h</span></div>`
    const got = focusables(document.getElementById('r'))
    expect(got.map((n) => n.value || n.textContent)).toEqual(['2', 'link'])
  })
})

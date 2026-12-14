// Modal keyboard handling shared by ProjectHub's own dialogs: Tab and Shift+Tab stay
// inside the dialog, Escape closes it and goes no further, and focus returns to whatever
// opened it.
//
// The trap follows `rootRef`: it switches on when the element appears and off when it goes
// (or the component unmounts), so it works both for a dialog component and for a v-if'd
// dialog inside a bigger view.
//
// Escape is heard in two places. Inside the dialog a bubble-phase listener on the root runs
// after the dialog's own controls, so a child that already handled Escape (an open dropdown
// calls preventDefault) keeps the dialog open; the root then stops the event so Nextcloud's
// document handlers never see it. A click on dead space moves focus to <body>, where the
// root never hears the key, so a capture-phase document listener covers Escape from outside
// the root. Only the innermost open trap acts.
import { nextTick, onBeforeUnmount, unref, watch } from 'vue'

const FOCUSABLE = 'input:not([type="hidden"]), select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])'
const stack = []

function visible(n) {
  // checkVisibility handles display:none ancestors and position:fixed (offsetParent does
  // not). Browsers without it, and jsdom, count everything not hidden or disabled.
  return typeof n.checkVisibility === 'function' ? n.checkVisibility() : true
}

/** The dialog's Tab stops in document order. A radio group is one stop, as natively. */
export function focusables(root) {
  if (!root) return []
  const nodes = [...root.querySelectorAll(FOCUSABLE)]
    .filter((n) => !n.disabled && !n.closest('[hidden], [inert]') && visible(n))
  return nodes.filter((n) => {
    if (n.type !== 'radio' || !n.name) return true
    const group = nodes.filter((m) => m.type === 'radio' && m.name === n.name)
    const checked = group.find((m) => m.checked)
    return checked ? n === checked : n === group[0]
  })
}

/**
 * @param {import('vue').Ref<HTMLElement|null>} rootRef the dialog (or its scrim)
 * @param {object} opts
 * @param {() => void} opts.onEscape called on Escape; decide there whether to close (e.g. not while busy)
 * @param {import('vue').Ref<HTMLElement|null>|(() => HTMLElement|null)} [opts.initialFocus]
 *   focused when the trap starts; defaults to keeping focus already inside, else the first stop, else the root
 * @param {boolean|((opener: Element|null) => void)} [opts.restoreFocus=true] true returns focus to the
 *   element that was focused when the trap started; a function does its own restoring
 */
export function useFocusTrap(rootRef, { onEscape, initialFocus = null, restoreFocus = true } = {}) {
  const trap = {}
  let root = null
  let opener = null

  const isTop = () => stack[stack.length - 1] === trap

  function escape(e) {
    e.preventDefault()
    e.stopPropagation()
    onEscape?.()
  }

  function onRootKey(e) {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !isTop()) return
    escape(e)
  }

  function onDocKey(e) {
    if (!root || !isTop()) return
    if (e.key === 'Tab') {
      trapTab(e)
    } else if (e.key === 'Escape' && !e.isComposing && !root.contains(e.target)) {
      escape(e)
    }
  }

  function trapTab(e) {
    // Moved by hand, so the order is the same in every browser and in tests.
    e.preventDefault()
    const nodes = focusables(root)
    const active = document.activeElement
    if (!nodes.length) {
      if (!root.contains(active)) root.focus?.()
      return
    }
    const i = nodes.indexOf(active)
    const next = i === -1
      ? (e.shiftKey ? nodes[nodes.length - 1] : nodes[0])
      : nodes[(i + (e.shiftKey ? -1 : 1) + nodes.length) % nodes.length]
    next.focus()
  }

  function activate(el) {
    root = el
    opener = document.activeElement
    stack.push(trap)
    root.addEventListener('keydown', onRootKey)
    document.addEventListener('keydown', onDocKey, true)
    const wanted = typeof initialFocus === 'function' ? initialFocus() : unref(initialFocus)
    if (wanted) wanted.focus?.()
    else if (!root.contains(document.activeElement)) (focusables(root)[0] || root).focus?.()
  }

  function deactivate() {
    if (!root) return
    root.removeEventListener('keydown', onRootKey)
    document.removeEventListener('keydown', onDocKey, true)
    const i = stack.indexOf(trap)
    if (i !== -1) stack.splice(i, 1)
    root = null
    const back = opener
    opener = null
    if (typeof restoreFocus === 'function') restoreFocus(back)
    else if (restoreFocus && back?.isConnected) nextTick(() => { if (back.isConnected) back.focus?.() })
  }

  watch(() => unref(rootRef), (el) => {
    if (el === root) return
    deactivate()
    if (el) activate(el)
  }, { flush: 'post', immediate: true })
  onBeforeUnmount(deactivate)

  return { deactivate }
}

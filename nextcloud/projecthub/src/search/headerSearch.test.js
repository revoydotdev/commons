import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { init, mountHeaderSearch, orderProviders, safeHref, safeThumb, searchVm } from './headerSearch.js'

const ORIGIN = 'https://example.test'

describe('link and thumbnail safety', () => {
  it('keeps http(s) links, resolves relative ones, drops script and data URLs', () => {
    expect(safeHref('/cloud/f/12', ORIGIN)).toBe(`${ORIGIN}/cloud/f/12`)
    expect(safeHref('https://other.test/x', ORIGIN)).toBe('https://other.test/x')
    expect(safeHref('javascript:alert(1)', ORIGIN)).toBeNull()
    expect(safeHref('data:text/html,x', ORIGIN)).toBeNull()
    expect(safeHref('', ORIGIN)).toBeNull()
    expect(safeHref(undefined, ORIGIN)).toBeNull()
  })
  it('loads thumbnails from this server only', () => {
    expect(safeThumb('/cloud/core/preview?fileId=1', ORIGIN)).toBe(`${ORIGIN}/cloud/core/preview?fileId=1`)
    expect(safeThumb('https://tracker.test/p.png', ORIGIN)).toBeNull()
  })
  it('orders providers like Nextcloud (order, then name)', () => {
    const out = orderProviders([{ id: 'b', name: 'B', order: 5 }, { id: 'a', name: 'A', order: 5 }, { id: 'c', name: 'C', order: 1 }, null])
    expect(out.map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })
})

describe('header search field', () => {
  let menu
  let button
  let ncClicks

  function json(data) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ocs: { data } }) })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = '<header id="header"><div class="header-end"><div class="unified-search-menu"><search class="unified-search-input"><button type="button" class="unified-search-input__button" aria-expanded="false">Search</button></search></div><div id="notifications"></div></div></header><main id="elsewhere"></main>'
    menu = document.querySelector('.unified-search-menu')
    button = menu.querySelector('button')
    ncClicks = 0
    button.addEventListener('click', () => { ncClicks++ }) // stands in for Nextcloud's own handler
    menu.__vue__ = { supportsLocalSearch: false, showUnifiedSearch: false, queryText: '' }
    window.requestAnimationFrame = (cb) => cb()
    globalThis.fetch = vi.fn((url) => {
      if (url.includes('/search/providers?')) return json([{ id: 'files', name: 'Files', order: 1 }, { id: 'talk', name: 'Talk', order: 2 }])
      if (url.includes('/providers/files/')) return json({ entries: [{ title: 'Budget.ods', subline: 'Board', resourceUrl: '/cloud/f/1' }, { title: 'Evil', resourceUrl: 'javascript:alert(1)' }] })
      return json({ entries: [] })
    })
    init()
  })

  afterEach(() => {
    vi.useRealTimers()
    delete globalThis.fetch
  })

  it('the spyglass opens a field that stays, instead of Nextcloud\'s dialog', () => {
    button.click()
    const box = menu.querySelector('.ph-search')
    expect(box.hidden).toBe(false)
    expect(ncClicks).toBe(0)
    expect(menu.__vue__.showUnifiedSearch).toBe(false)
    expect(document.activeElement).toBe(menu.querySelector('.ph-search__input'))
    vi.advanceTimersByTime(5000)
    expect(box.hidden).toBe(false) // nothing replaces it after a moment
  })

  it('apps with their own in-page search keep Nextcloud\'s behaviour', () => {
    menu.__vue__.supportsLocalSearch = true
    button.click()
    expect(ncClicks).toBe(1)
    expect(menu.querySelector('.ph-search')).toBeNull() // no field is built for these apps
  })

  it('typing shows grouped results below; unsafe links are dropped', async () => {
    button.click()
    const input = menu.querySelector('.ph-search__input')
    input.value = 'budget'
    input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(300)
    const results = menu.querySelector('.ph-search__results')
    expect(results.hidden).toBe(false)
    const items = [...results.querySelectorAll('a.ph-search__item')]
    expect(items.map((a) => a.textContent)).toEqual(['Budget.odsBoard'])
    expect(items[0].getAttribute('href')).toBe(`${window.location.origin}/cloud/f/1`)
    expect(results.querySelector('.ph-search__group-name').textContent).toBe('Files')
    expect(results.textContent).not.toContain('Talk') // empty groups are left out
  })

  it('one character does not search', async () => {
    button.click()
    const input = menu.querySelector('.ph-search__input')
    input.value = 'b'
    input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(300)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('Escape closes it; an outside click closes it only while it is empty', async () => {
    button.click()
    const box = menu.querySelector('.ph-search')
    const input = menu.querySelector('.ph-search__input')
    input.value = 'budget'
    document.getElementById('elsewhere').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(box.hidden).toBe(false)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(box.hidden).toBe(true)
    button.click()
    document.getElementById('elsewhere').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(box.hidden).toBe(true)
  })

  it('"Show all results" opens Nextcloud\'s dialog with the query filled in', async () => {
    button.click()
    const input = menu.querySelector('.ph-search__input')
    input.value = 'budget'
    input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(300)
    menu.querySelector('.ph-search__all').click()
    expect(menu.__vue__.queryText).toBe('budget')
    expect(menu.__vue__.showUnifiedSearch).toBe(true)
    expect(menu.querySelector('.ph-search').hidden).toBe(true)
  })

  it('"Show all results" reaches the UnifiedSearch component under NC 34\'s wrapper instance', async () => {
    const inner = { supportsLocalSearch: false, showUnifiedSearch: false, queryText: '' }
    menu.__vue__ = { $children: [inner] }
    button.click()
    const input = menu.querySelector('.ph-search__input')
    input.value = 'minutes'
    input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(300)
    menu.querySelector('.ph-search__all').click()
    expect(inner.queryText).toBe('minutes')
    expect(inner.showUnifiedSearch).toBe(true)
  })

  it('builds the field once per menu, on the first spyglass click', () => {
    expect(menu.querySelector('.ph-search')).toBeNull()
    button.click()
    const first = mountHeaderSearch(menu)
    expect(mountHeaderSearch(menu)).toBe(first)
    expect(menu.querySelectorAll('.ph-search').length).toBe(1)
  })
})

describe('searchVm', () => {
  it('finds the owning instance on the wrapper or one of its children, else null', () => {
    const inner = { supportsLocalSearch: true }
    expect(searchVm({ __vue__: inner }, 'supportsLocalSearch')).toBe(inner)
    expect(searchVm({ __vue__: { $children: [{}, inner] } }, 'supportsLocalSearch')).toBe(inner)
    expect(searchVm({ __vue__: { $children: [] } }, 'supportsLocalSearch')).toBeNull()
    expect(searchVm({}, 'supportsLocalSearch')).toBeNull()
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ctx = (id) => ({
  project: { id, name: `Group ${id}`, url: `/p/${id}` },
  tabs: [{ key: 'home', label: 'Home', url: `/p/${id}` }, { key: 'chat', label: 'Talk', url: '/call/x' }],
})
const ok = (body) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
const status = (code) => ({ ok: false, status: code, json: () => Promise.reject(new Error('no body')) })
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

let bar
let fetchMock
let originalPush
let originalReplace
let listeners = []

async function load(path) {
  vi.resetModules()
  document.body.innerHTML = '<header id="header"><div class="header-start"></div></header><div id="content"></div>'
  window.history.replaceState({}, '', path)
  bar = await import('./bar.js')
  await flush()
}

async function go(path) {
  window.history.pushState({}, '', path)
  await flush()
}

const barEl = () => document.getElementById('projecthub-bar')

beforeEach(() => {
  vi.useFakeTimers()
  originalPush = window.history.pushState
  originalReplace = window.history.replaceState
  listeners = []
  const add = window.addEventListener
  window.addEventListener = function (type, fn, ...rest) {
    if (type === 'ph:navigate' || type === 'popstate') listeners.push([type, fn])
    return add.call(this, type, fn, ...rest)
  }
  window.addEventListener.__orig = add
  fetchMock = vi.fn()
  window.fetch = fetchMock
})
afterEach(() => {
  vi.useRealTimers()
  window.history.pushState = originalPush
  window.history.replaceState = originalReplace
  for (const [type, fn] of listeners) window.removeEventListener(type, fn)
  window.addEventListener = window.addEventListener.__orig
  document.body.className = ''
  document.body.innerHTML = ''
})

describe('project bar context cache', () => {
  it('caches a 200 and does not refetch on a second navigation to the same key', async () => {
    fetchMock.mockResolvedValue(ok(ctx(1)))
    await load('/call/abc')
    expect(barEl()).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await go('/apps/files/')
    expect(barEl()).toBeNull()
    await go('/call/abc')
    expect(barEl()).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(document.body.classList.contains('ph-app-spreed')).toBe(true)
  })

  it('caches a 404 as "not a project" and does not refetch', async () => {
    fetchMock.mockResolvedValue(status(404))
    await load('/call/zzz')
    expect(barEl()).toBeNull()
    await go('/apps/files/')
    await go('/call/zzz')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(barEl()).toBeNull()
  })

  it('keeps an existing bar on a transient error, does not cache, and retries', async () => {
    fetchMock.mockResolvedValueOnce(ok(ctx(1)))
    await load('/call/abc')
    expect(barEl()).not.toBeNull()
    fetchMock.mockResolvedValueOnce(status(500))
    await go('/call/def')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(barEl()).not.toBeNull()
    fetchMock.mockResolvedValueOnce(ok(ctx(2)))
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(barEl().textContent).toContain('Group 2')
  })

  it('refetches on the next navigation to the same key after a network error', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await load('/call/abc')
    expect(barEl()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValue(ok(ctx(3)))
    await go('/call/abc?x=1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(barEl().textContent).toContain('Group 3')
  })

  it('stops retrying after the backoff schedule', async () => {
    fetchMock.mockResolvedValue(status(503))
    await load('/call/abc')
    for (const ms of [1000, 3000, 10000, 60000]) { await vi.advanceTimersByTimeAsync(ms); await flush() }
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(barEl()).toBeNull()
  })

  it('ignores a stale response from a superseded navigation', async () => {
    let resolveA
    fetchMock.mockImplementationOnce(() => new Promise((r) => { resolveA = r }))
    await load('/call/aaa')
    fetchMock.mockResolvedValueOnce(ok(ctx(2)))
    await go('/call/bbb')
    expect(barEl().textContent).toContain('Group 2')
    resolveA(ok(ctx(1)))
    await flush()
    expect(barEl().textContent).toContain('Group 2')
    expect(barEl().textContent).not.toContain('Group 1')
  })

  it('does not fire a second request for the same key while one is in flight', async () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}))
    await load('/call/abc')
    await go('/call/abc?x=1')
    window.dispatchEvent(new Event('popstate'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('loadContext classifies answers', async () => {
    await load('/apps/files/')
    expect(await bar.loadContext('spreed', 't', { fetch: () => Promise.resolve(status(404)) })).toEqual({ ok: true, ctx: null })
    expect(await bar.loadContext('spreed', 't', { fetch: () => Promise.resolve(status(500)) })).toEqual({ ok: false })
    expect(await bar.loadContext('spreed', 't', { fetch: () => Promise.reject(new Error('x')) })).toEqual({ ok: false })
    expect(await bar.loadContext('spreed', 't', { fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('bad')) }) })).toEqual({ ok: false })
    expect((await bar.loadContext('spreed', 't', { fetch: () => Promise.resolve(ok({})) })).ctx).toBeNull()
  })
})

describe('sweepSectionPages', () => {
  it('hides section pages only inside the page list / recent widgets', async () => {
    await load('/apps/files/')
    document.getElementById('content').innerHTML = `
      <ul class="page-list"><li class="page-list-drag-item" id="a"><a href="/index.php/apps/collectives/Team-5/Docs-Files-12">Docs</a></li>
        <li class="page-list-drag-item" id="b"><a href="/index.php/apps/collectives/Team-5/Notes-13">Notes</a></li></ul>
      <div class="recent-pages-widget"><a id="r" href="/index.php/apps/collectives/Team-5/Schedule-14">S</a></div>
      <a id="out" href="/index.php/apps/collectives/Team-5/To-dos-15">outside</a>`
    bar.sweepSectionPages()
    expect(document.getElementById('a').classList.contains('ph-hidden-page')).toBe(true)
    expect(document.getElementById('b').classList.contains('ph-hidden-page')).toBe(false)
    expect(document.getElementById('r').classList.contains('ph-hidden-page')).toBe(true)
    expect(document.getElementById('out').classList.contains('ph-hidden-page')).toBe(false)
  })
})

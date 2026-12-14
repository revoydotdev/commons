import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => `/cloud${p}` }))

async function runAt(url) {
  window.history.replaceState(null, '', url)
  const replace = vi.fn()
  const real = window.location
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { pathname: real.pathname, search: real.search, replace },
  })
  vi.resetModules()
  await import('./collectives-redirect.js')
  Object.defineProperty(window, 'location', { configurable: true, value: real })
  return replace
}

describe('collectives landing redirect', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    sessionStorage.clear()
  })
  afterEach(() => vi.restoreAllMocks())

  it('sends a bare landing to the project home', async () => {
    const replace = await runAt('/cloud/apps/collectives/Book-Club-63')
    expect(replace).toHaveBeenCalledWith('/cloud/apps/projecthub/p/63')
  })

  it('stays on the wiki when the server saw ?ph=wiki, even after Collectives dropped the query', async () => {
    // What Nextcloud renders for provideInitialState('wikiLanding', true).
    document.body.innerHTML = '<input type="hidden" id="initial-state-projecthub-wikiLanding" value="dHJ1ZQ==">'
    const replace = await runAt('/cloud/apps/collectives/Book-Club-63')
    expect(replace).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('projecthub.wiki.63')).toBe('1')
  })

  it('stays on the wiki when ?ph=wiki is still in the URL', async () => {
    const replace = await runAt('/cloud/apps/collectives/Book-Club-63?ph=wiki')
    expect(replace).not.toHaveBeenCalled()
  })
})

// The first-load budget depends on these boundaries: every tab except Home is an async
// component, so its chunk (and CSS) is fetched only when the tab opens. Vite's chunking is
// configured in vite.config.mjs; this keeps a refactor from pulling a tab into the entry.
import { describe, expect, it } from 'vitest'
import { VIEWS } from './views.js'

describe('shell lazy boundaries', () => {
  it.each(Object.keys(VIEWS))('the %s tab is an async component', (tab) => {
    // defineAsyncComponent returns an object carrying its loader; a synchronous import would not.
    expect(VIEWS[tab].component.__asyncLoader).toBeTypeOf('function')
  })

  it('covers every non-home tab the shell mounts', () => {
    expect(Object.keys(VIEWS).sort()).toEqual(['board', 'files', 'schedule', 'todos'])
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ handlers: [] }))
vi.mock('@nextcloud/axios', () => ({
  default: { interceptors: { request: { use: (fn) => { h.handlers.push(fn) } } } },
}))

import { _resetWriteTrackerForTests, getWriteVersion, installWriteTracker } from './writeTracker.js'

beforeEach(() => {
  h.handlers.length = 0
  _resetWriteTrackerForTests()
})

describe('writeTracker', () => {
  it('ignores reads and counts writes, case-insensitively', () => {
    installWriteTracker()
    const run = (method) => h.handlers[0]({ method })
    for (const m of ['get', 'GET', 'head', 'options', 'PROPFIND', 'report']) run(m)
    expect(getWriteVersion()).toBe(0)
    for (const m of ['post', 'PUT', 'delete', 'MOVE', 'copy', 'MKCOL', 'patch']) run(m)
    expect(getWriteVersion()).toBe(7)
  })
  it('returns the config unchanged', () => {
    installWriteTracker()
    const cfg = { method: 'get' }
    expect(h.handlers[0](cfg)).toBe(cfg)
  })
  it('installs a single interceptor', () => {
    installWriteTracker()
    installWriteTracker()
    expect(h.handlers).toHaveLength(1)
  })
})

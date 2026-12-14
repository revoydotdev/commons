import { describe, expect, it } from 'vitest'
import { STALE_MS, createViewCache } from './viewCache.js'

function make() {
  const clock = { t: 1000 }
  return { clock, c: createViewCache({ now: () => clock.t }) }
}

describe('viewCache', () => {
  it('reuses within STALE_MS', () => {
    const { clock, c } = make()
    c.deactivated('home', 0)
    clock.t += STALE_MS
    expect(c.shouldRemount('home', clock.t, 0)).toBe(false)
  })
  it('remounts after STALE_MS', () => {
    const { clock, c } = make()
    c.deactivated('home', 0)
    clock.t += STALE_MS + 1
    expect(c.shouldRemount('home', clock.t, 0)).toBe(true)
  })
  it('remounts after a write', () => {
    const { clock, c } = make()
    c.deactivated('files', 3)
    expect(c.shouldRemount('files', clock.t + 1, 4)).toBe(true)
    expect(c.shouldRemount('files', clock.t + 1, 3)).toBe(false)
  })
  it('is independent per key and never remounts an unknown key', () => {
    const { clock, c } = make()
    c.deactivated('home', 0)
    c.deactivated('todos', 5)
    expect(c.shouldRemount('home', clock.t, 5)).toBe(true)
    expect(c.shouldRemount('todos', clock.t, 5)).toBe(false)
    expect(c.shouldRemount('files', clock.t + 10 * STALE_MS, 99)).toBe(false)
  })
  it('bump changes only that tab generation', () => {
    const { c } = make()
    c.bump('home')
    expect(c.generation('home')).toBe(1)
    expect(c.generation('files')).toBe(0)
  })
})

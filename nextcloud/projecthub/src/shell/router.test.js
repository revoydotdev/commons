import { describe, expect, it } from 'vitest'
import { parseRoute, routeForAnchor, tabUrl } from './router.js'

describe('parseRoute', () => {
  it('home for the bare project path, with and without index.php and trailing slash', () => {
    expect(parseRoute('/apps/projecthub/p/7', 7)).toMatchObject({ tab: 'home', rest: '' })
    expect(parseRoute('/index.php/apps/projecthub/p/7/', 7)).toMatchObject({ tab: 'home', base: '/index.php/apps/projecthub/p/7' })
  })
  it('reads the tab and the rest of the path', () => {
    expect(parseRoute('/apps/projecthub/p/7/files/Docs/My%20Plan', 7)).toMatchObject({ tab: 'files', rest: 'Docs/My Plan' })
    expect(parseRoute('/apps/projecthub/p/7/schedule', 7).tab).toBe('schedule')
  })
  it('rejects other projects, unknown tabs and the data endpoints', () => {
    expect(parseRoute('/apps/projecthub/p/8/files', 7)).toBeNull()
    expect(parseRoute('/apps/projecthub/p/7/nope', 7)).toBeNull()
    expect(parseRoute('/apps/projecthub/p/7/data/todos', 7)).toBeNull()
    expect(parseRoute('/apps/projecthub/p/17/files', 7)).toBeNull()
  })
})

describe('tabUrl', () => {
  it('builds tab urls and encodes the rest', () => {
    expect(tabUrl('/p/7', 'home')).toBe('/p/7')
    expect(tabUrl('/p/7', 'files', 'Docs/a b')).toBe('/p/7/files/Docs/a%20b')
  })
})

describe('routeForAnchor', () => {
  const a = (href, extra = {}) => ({ getAttribute: () => href, target: '', ...extra })
  const ev = (o = {}) => ({ defaultPrevented: false, button: 0, ...o })
  it('claims same-project hub links only', () => {
    const o = 'http://x.test'
    expect(routeForAnchor(a('/apps/projecthub/p/7/todos'), ev(), 7, o)).toMatchObject({ tab: 'todos' })
    expect(routeForAnchor(a('/apps/projecthub/p/9/todos'), ev(), 7, o)).toBeNull()
    expect(routeForAnchor(a('http://evil.test/apps/projecthub/p/7/todos'), ev(), 7, o)).toBeNull()
    expect(routeForAnchor(a('/apps/projecthub/p/7/todos'), ev({ ctrlKey: true }), 7, o)).toBeNull()
    expect(routeForAnchor(a('/apps/projecthub/p/7/todos', { target: '_blank' }), ev(), 7, o)).toBeNull()
  })
})

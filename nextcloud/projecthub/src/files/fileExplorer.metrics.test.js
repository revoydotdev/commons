// Request-count scenarios for the project file explorer. Every axios call the component makes
// is counted; the budgets are ratchets (lower them when a scenario gets cheaper).
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { recordMetric } from '../lib/testMetrics.js'

const h = vi.hoisted(() => ({ calls: [], handler: null }))
vi.mock('@nextcloud/initial-state', () => ({ loadState: (a, k) => ({ user: { uid: 'alice' }, project: { id: 7 } })[k] }))
vi.mock('@nextcloud/router', () => ({
  generateUrl: (p) => p,
  generateRemoteUrl: (p) => `https://nc.test/remote.php/${p}`,
}))
vi.mock('@nextcloud/axios', () => ({
  default: {
    request: (cfg) => { h.calls.push(cfg); return h.handler(cfg) },
    get: (url) => { h.calls.push({ method: 'GET', url }); return h.handler({ method: 'GET', url }) },
    post: vi.fn(),
  },
}))

import FileExplorer from './FileExplorer.vue'

const BASE = '/remote.php/dav/files/alice/Team%20A'
const entry = (href, { dir = false, id = 1, perms = 'RGDNVCK', size = 5 } = {}) => `
<d:response><d:href>${href}</d:href><d:propstat><d:prop>
<d:getlastmodified>Wed, 21 Oct 2026 07:28:00 GMT</d:getlastmodified>${dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype>`}
<oc:fileid>${id}</oc:fileid><oc:permissions>${perms}</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
const multi = (...rs) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${rs.join('')}</d:multistatus>`

// Root: 30 loose files plus a Docs folder (listed first). Docs holds a Sub folder and a file.
const rootXml = multi(
  entry(`${BASE}/`, { dir: true }),
  entry(`${BASE}/Docs/`, { dir: true, id: 10 }),
  ...Array.from({ length: 30 }, (_, i) => entry(`${BASE}/file-${String(i).padStart(2, '0')}.txt`, { id: 100 + i })),
)
const docsXml = multi(
  entry(`${BASE}/Docs/`, { dir: true, id: 10 }),
  entry(`${BASE}/Docs/Sub/`, { dir: true, id: 12 }),
  entry(`${BASE}/Docs/Plan.txt`, { id: 20 }),
)
const subXml = multi(entry(`${BASE}/Docs/Sub/`, { dir: true, id: 12 }), entry(`${BASE}/Docs/Sub/Notes.txt`, { id: 21 }))

function setup() {
  h.calls = []
  h.handler = (cfg) => {
    if (cfg.method === 'GET') return Promise.resolve({ data: { mount: 'Team A' } })
    if (cfg.method === 'PROPFIND') {
      if (cfg.url.endsWith('/Team%20A')) return Promise.resolve({ data: rootXml })
      if (cfg.url.endsWith('/Docs/Sub')) return Promise.resolve({ data: subXml })
      if (cfg.url.endsWith('/Docs')) return Promise.resolve({ data: docsXml })
      return Promise.reject({ response: { status: 404 } })
    }
    return Promise.resolve({})
  }
  return mount(FileExplorer, { props: { projectId: 7, navigate: vi.fn() } })
}

describe('FileExplorer request budgets', () => {
  it('open: mounting on a folder of 30 entries', async () => {
    const w = setup()
    await flushPromises()
    const n = h.calls.length
    expect(w.findAll('.phx__name')).toHaveLength(31)
    expect(n).toBeLessThanOrEqual(2)
    recordMetric('files.open', n)
  })

  it('navigate: into Docs, into Sub, back to Docs by the breadcrumb', async () => {
    const w = setup()
    await flushPromises()
    const before = h.calls.length
    await w.findAll('.phx__open')[0].trigger('click') // Docs
    await flushPromises()
    await w.findAll('.phx__open')[0].trigger('click') // Sub
    await flushPromises()
    const crumb = w.findAll('.phx__crumbs .phx__link').find((b) => b.text() === 'Docs')
    await crumb.trigger('click')
    await flushPromises()
    const n = h.calls.length - before
    expect(w.find('.phx__crumbs [aria-current=page]').text()).toBe('Docs')
    expect(n).toBeLessThanOrEqual(3)
    recordMetric('files.navigate', n)
  })

  it('upload5: five small files into the folder shown', async () => {
    const w = setup()
    await flushPromises()
    const before = h.calls.length
    const input = w.find('input[type=file]')
    const files = ['a', 'b', 'c', 'd', 'e'].map((n) => new File(['x'], `${n}.txt`))
    Object.defineProperty(input.element, 'files', { value: files, configurable: true })
    await input.trigger('change')
    await flushPromises()
    const n = h.calls.length - before
    expect(h.calls.filter((c) => c.method === 'PUT')).toHaveLength(5)
    expect(n).toBeLessThanOrEqual(7)
    recordMetric('files.upload5', n)
  })

  it('move: one file into Docs, from the Move dialog', async () => {
    const w = setup()
    await flushPromises()
    await w.find('button[aria-label="Move file-00.txt"]').trigger('click')
    await flushPromises()
    const docs = w.findAll('.phx__picker .phx__link').find((b) => b.text() === 'Docs')
    await docs.trigger('click')
    await flushPromises()
    const before = h.calls.length
    await w.find('form[role=dialog]').trigger('submit')
    await flushPromises()
    const n = h.calls.length - before
    expect(h.calls.some((c) => c.method === 'MOVE')).toBe(true)
    expect(n).toBeLessThanOrEqual(4)
    recordMetric('files.move', n)
  })
})

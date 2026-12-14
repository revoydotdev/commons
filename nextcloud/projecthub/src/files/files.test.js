import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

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
import * as dav from './dav.js'
import {
  crumbs, formatSize, nameProblem, stripLeadingDots, opensInViewer, sortEntries, uniqueName, viewEntries, encodePath,
} from './paths.js'

const entry = (xmlHref, { dir = false, id = 1, perms = 'RGDNVW', size = 5, type = 'text/plain', mod = 'Wed, 21 Oct 2026 07:28:00 GMT' } = {}) => `
<d:response><d:href>${xmlHref}</d:href><d:propstat><d:prop>
<d:getlastmodified>${mod}</d:getlastmodified>${dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength><d:getcontenttype>${type}</d:getcontenttype>`}
<oc:fileid>${id}</oc:fileid><oc:permissions>${perms}</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
const multi = (...rs) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${rs.join('')}</d:multistatus>`
const BASE = '/remote.php/dav/files/alice/Team%20A'

describe('paths helpers', () => {
  it('breadcrumbs, encoding, names', () => {
    expect(crumbs('Docs/Q4 plans')).toEqual([
      { name: 'Files - Folders', path: '' }, { name: 'Docs', path: 'Docs' }, { name: 'Q4 plans', path: 'Docs/Q4 plans' }])
    expect(encodePath('a b/ü#?')).toBe('a%20b/%C3%BC%23%3F')
    expect(nameProblem('')).toBeTruthy()
    expect(nameProblem('a/b')).toBeTruthy()
    expect(nameProblem('..')).toBeTruthy()
    expect(nameProblem('ok.txt')).toBe('')
    expect(nameProblem('...')).toBeTruthy()
  })

  it('strips leading periods and hides internal dot folders', () => {
    expect(stripLeadingDots('.env')).toBe('env')
    expect(stripLeadingDots('..a.b')).toBe('a.b')
    expect(stripLeadingDots('ok.txt')).toBe('ok.txt')
    const v = viewEntries('', [
      { name: '.Message Board Files', isDir: true }, { name: '.attachments', isDir: true },
      { name: '.notes.txt', isDir: false }, { name: 'a.txt', isDir: false },
    ])
    expect(v.map((e) => e.label ?? e.name)).toEqual(['notes.txt', 'a.txt'])
    expect(v[0].name).toBe('.notes.txt')
    expect(formatSize(1536)).toBe('1.5 KB')
  })
  it('unique names on collision', () => {
    expect(uniqueName('a.pdf', ['a.pdf', 'a (2).pdf'])).toBe('a (3).pdf')
    expect(uniqueName('b', ['b'])).toBe('b (2)')
    expect(uniqueName('c.txt', [])).toBe('c.txt')
  })
  it('sorts folders first, by name (natural), modified, size', () => {
    const es = [
      { name: 'b10', isDir: false, size: 1, mtime: 3 }, { name: 'b2', isDir: false, size: 9, mtime: 1 },
      { name: 'z', isDir: true, size: 0, mtime: 0 }]
    expect(sortEntries(es).map((e) => e.name)).toEqual(['z', 'b2', 'b10'])
    expect(sortEntries(es, 'size', 'desc').map((e) => e.name)).toEqual(['z', 'b2', 'b10'])
    expect(sortEntries(es, 'modified', 'desc').map((e) => e.name)).toEqual(['z', 'b10', 'b2'])
  })
  it('shows only real folders and files', () => {
    const root = viewEntries('', [{ name: 'old.txt', isDir: false }])
    expect(root.map((e) => e.name)).toEqual(['old.txt'])
    expect(viewEntries('', [{ name: 'Docs', isDir: true }]).filter((e) => e.name === 'Docs')).toHaveLength(1)
    const docs = viewEntries('Docs', [], [{ title: 'Notes', emoji: '📝', url: '/w/1', ts: 5 }])
    expect(docs).toEqual([])
    expect(viewEntries('Uploads', [], [{ title: 'x' }])).toEqual([])
  })
  it('viewer opens office, images and pdf but not zips', () => {
    expect(opensInViewer({ mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBe(true)
    expect(opensInViewer({ mime: 'image/png' })).toBe(true)
    expect(opensInViewer({ mime: 'application/zip' })).toBe(false)
    expect(opensInViewer({ mime: 'text/plain', wiki: true })).toBe(false)
  })
})

describe('dav', () => {
  beforeEach(() => { h.calls = [] })

  it('parses a listing, strips the mount, decodes names, reads permissions', () => {
    const xml = multi(
      entry(`${BASE}/Docs/`, { dir: true, id: 10, perms: 'RGDNVCK' }),
      entry(`${BASE}/Docs/Q4%20plan.docx`, { id: 11, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
      entry(`${BASE}/Docs/Sub/`, { dir: true, id: 12, perms: 'RGDNVCK' }),
      entry(`${BASE}/Docs/ro.txt`, { id: 13, perms: 'RG' }),
    )
    const r = dav.parseListing(xml, 'alice', 'Team A', 'Docs')
    expect(r.self).toMatchObject({ path: 'Docs', isDir: true, canCreate: true })
    expect(r.entries.map((e) => e.path)).toEqual(['Docs/Q4 plan.docx', 'Docs/Sub', 'Docs/ro.txt'])
    expect(r.entries[0]).toMatchObject({ name: 'Q4 plan.docx', fileId: 11, isDir: false, size: 5, canDelete: true, canRename: true })
    expect(r.entries[1].isDir).toBe(true)
    expect(r.entries[2]).toMatchObject({ canDelete: false, canRename: false })
    expect(r.entries[0].mtime).toBe(Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))
  })

  it('parses the mount root as path ""', () => {
    const r = dav.parseListing(multi(entry(`${BASE}/`, { dir: true }), entry(`${BASE}/a.txt`)), 'alice', 'Team A', '')
    expect(r.self.path).toBe('')
    expect(r.entries.map((e) => e.path)).toEqual(['a.txt'])
  })

  it('list returns exists=false on 404', async () => {
    h.handler = () => Promise.reject({ response: { status: 404 } })
    expect(await dav.list('alice', 'Team A', 'Docs')).toMatchObject({ exists: false, entries: [] })
  })

  it('urls are encoded and move sends an absolute Destination', async () => {
    h.handler = () => Promise.resolve({})
    await dav.move('alice', 'Team A', 'Docs/a b.txt', 'Docs/c.txt')
    expect(h.calls[0].method).toBe('MOVE')
    expect(h.calls[0].url).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/Docs/a%20b.txt')
    expect(h.calls[0].headers.Destination).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/Docs/c.txt')
  })

  it('finds the newest trash item for a path and restores it', async () => {
    const t = (href, loc, at) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>
<nc:trashbin-filename>x</nc:trashbin-filename><nc:trashbin-original-location>${loc}</nc:trashbin-original-location>
<nc:trashbin-deletion-time>${at}</nc:trashbin-deletion-time></d:prop></d:propstat></d:response>`
    const xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns">
<d:response><d:href>/remote.php/dav/trashbin/alice/trash/</d:href></d:response>
${t('/remote.php/dav/trashbin/alice/trash/a.txt.d1', 'Team A/Docs/a.txt', 1)}
${t('/remote.php/dav/trashbin/alice/trash/a.txt.d9', 'Team A/Docs/a.txt', 9)}
${t('/remote.php/dav/trashbin/alice/trash/b.txt.d5', 'Team A/b.txt', 5)}</d:multistatus>`
    h.handler = () => Promise.resolve({ data: xml })
    const item = await dav.findInTrash('alice', 'Team A', 'Docs/a.txt')
    expect(item.href).toBe('/remote.php/dav/trashbin/alice/trash/a.txt.d9')
    await dav.restoreFromTrash('alice', item)
    const mv = h.calls.at(-1)
    expect(mv.method).toBe('MOVE')
    expect(mv.headers.Destination).toBe('https://nc.test/remote.php/dav/trashbin/alice/restore/a.txt.d9')
    expect(await dav.findInTrash('alice', 'Team A', 'nope.txt')).toBe(null)
  })

  it('small files use one PUT', async () => {
    h.handler = () => Promise.resolve({})
    const p = vi.fn()
    await dav.upload('alice', 'Team A', new File(['hi'], 'a.txt', { type: 'text/plain' }), 'Uploads/a.txt', { onProgress: p })
    expect(h.calls.map((c) => c.method)).toEqual(['PUT'])
    expect(p).toHaveBeenLastCalledWith(1)
  })

  it('small files refuse to overwrite: the PUT carries If-None-Match: *', async () => {
    h.handler = () => Promise.resolve({})
    await dav.upload('alice', 'Team A', new File(['hi'], 'a.txt'), 'Uploads/a.txt')
    expect(h.calls[0].headers['If-None-Match']).toBe('*')
  })

  it('large files use chunked v2: MKCOL, ordered PUTs, MOVE .file', async () => {
    h.handler = () => Promise.resolve({})
    const file = new File([new Uint8Array(25)], 'big.bin')
    await dav.upload('alice', 'Team A', file, 'Uploads/big.bin', { chunkSize: 10 })
    expect(h.calls.map((c) => c.method)).toEqual(['MKCOL', 'PUT', 'PUT', 'PUT', 'MOVE'])
    expect(h.calls[0].url).toMatch(/\/dav\/uploads\/alice\/web-file-upload-/)
    expect(h.calls.slice(1, 4).map((c) => c.url.split('/').pop())).toEqual(['00001', '00002', '00003'])
    expect(h.calls[4].url.endsWith('/.file')).toBe(true)
    expect(h.calls[4].headers.Destination).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/Uploads/big.bin')
    expect(h.calls[4].headers['OC-Total-Length']).toBe('25')
  })

  it('a failed chunk cleans up the staging directory and rethrows', async () => {
    h.handler = (c) => (c.method === 'PUT' ? Promise.reject({ response: { status: 507 } }) : Promise.resolve({}))
    await expect(dav.upload('alice', 'Team A', new File([new Uint8Array(25)], 'x'), 'Uploads/x', { chunkSize: 10 })).rejects.toBeTruthy()
    expect(h.calls.at(-1).method).toBe('DELETE')
  })
})

describe('FileExplorer', () => {
  const rootXml = multi(
    entry(`${BASE}/`, { dir: true, perms: 'RGDNVCK' }),
    entry(`${BASE}/Docs/`, { dir: true, id: 10, perms: 'RGDNVCK' }),
    entry(`${BASE}/Uploads/`, { dir: true, id: 11, perms: 'RGDNVCK' }),
    entry(`${BASE}/loose.txt`, { id: 5 }),
    entry(`${BASE}/ro.txt`, { id: 6, perms: 'RG' }),
  )
  const docsXml = multi(
    entry(`${BASE}/Docs/`, { dir: true, perms: 'RGDNVCK' }),
    entry(`${BASE}/Docs/Plan.docx`, { id: 20, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
  )
  const uploadsXml = multi(entry(`${BASE}/Uploads/`, { dir: true, id: 11, perms: 'RGDNVCK' }))
  let nav
  function setup(extra = {}) {
    nav = vi.fn()
    h.calls = []
    h.handler = (cfg) => {
      if (cfg.method === 'GET') return Promise.resolve({ data: { mount: 'Team A' } })
      if (cfg.method === 'PROPFIND') {
        if (cfg.url.endsWith('/Team%20A')) return Promise.resolve({ data: rootXml })
        if (cfg.url.endsWith('/Docs')) return Promise.resolve({ data: docsXml })
        if (cfg.url.endsWith('/Uploads')) return Promise.resolve({ data: uploadsXml })
        return Promise.reject({ response: { status: 404 } })
      }
      return Promise.resolve({})
    }
    return mount(FileExplorer, { props: { projectId: 7, navigate: nav, ...extra } })
  }

  it('root shows real folders and loose files; folders first', async () => {
    const w = setup()
    await flushPromises()
    const names = w.findAll('.phx__name').map((n) => n.text())
    expect(names).toEqual(['Docs', 'Uploads', 'loose.txt', 'ro.txt'])
  })

  it('Docs is an ordinary folder; Office documents open in the Viewer', async () => {
    const w = setup()
    await flushPromises()
    await w.findAll('.phx__open')[0].trigger('click')
    await flushPromises()
    const names = w.findAll('.phx__name').map((n) => n.text())
    expect(names).toEqual(['Plan.docx'])
    await w.findAll('.phx__open').find((b) => b.text().includes('Plan.docx')).trigger('click')
    expect(nav).toHaveBeenLastCalledWith('/f/20')
    const open = vi.fn()
    window.OCA = { Viewer: { open } }
    await w.findAll('.phx__open').find((b) => b.text().includes('Plan.docx')).trigger('click')
    expect(open).toHaveBeenCalledWith({ path: '/Team A/Docs/Plan.docx' })
    expect(document.getElementById('ph-viewer-offset')).toBeNull()
    delete window.OCA
    // 1.27.0: Create New File is back in the explorer (as a menu), as well as on the front page.
    expect(w.text()).toContain('Create New File')
    expect(w.text()).toContain('New folder')
    expect(w.findAll('nav li').map((l) => l.text())).toEqual(['Files - Folders', 'Docs'])
  })

  it('delete asks first, then sends DELETE for that path', async () => {
    const w = setup()
    await flushPromises()
    await w.find('[aria-label="Delete loose.txt"]').trigger('click')
    expect(w.find('[role=dialog]').text()).toContain('Delete "loose.txt"?')
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(false)
    await w.find('form').trigger('submit')
    await flushPromises()
    const del = h.calls.find((c) => c.method === 'DELETE')
    expect(del.url).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/loose.txt')
  })

  it('deletes an empty folder but blocks a folder with contents', async () => {
    const w = setup()
    await flushPromises()
    await w.find('[aria-label="Delete Docs"]').trigger('click')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role=alert]').text()).toContain('Empty this folder')
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(false)
    await w.find('.phx__dactions button[type=button]').trigger('click')
    await w.find('[aria-label="Delete Uploads"]').trigger('click')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.calls.find((c) => c.method === 'DELETE').url).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/Uploads')
  })

  it('read-only items offer no rename or delete', async () => {
    const w = setup()
    await flushPromises()
    expect(w.find('[aria-label="Delete ro.txt"]').exists()).toBe(false)
    expect(w.find('[aria-label="Rename ro.txt"]').exists()).toBe(false)
    expect(w.find('[aria-label="Download ro.txt"]').exists()).toBe(true)
  })

  it('rename rejects a name that exists and sends MOVE otherwise', async () => {
    const w = setup()
    await flushPromises()
    await w.find('[aria-label="Rename loose.txt"]').trigger('click')
    await w.find('#phx-name').setValue('ro.txt')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role=alert]').text()).toContain('already exists')
    await w.find('#phx-name').setValue('new.txt')
    await w.find('form').trigger('submit')
    await flushPromises()
    const mv = h.calls.find((c) => c.method === 'MOVE')
    expect(mv.headers.Destination).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/new.txt')
  })

  it('a rename is recorded and Undo Change moves it back', async () => {
    sessionStorage.clear()
    const w = setup()
    await flushPromises()
    const undoBtn = () => w.findAll('.phx__bar button').find((b) => b.text() === 'Undo Change')
    expect(undoBtn().attributes('disabled')).toBeDefined()
    await w.find('[aria-label="Rename loose.txt"]').trigger('click')
    await w.find('#phx-name').setValue('new.txt')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(undoBtn().attributes('disabled')).toBeUndefined()
    await w.findAll('.phx__bar button').find((b) => b.text().startsWith('History')).trigger('click')
    expect(w.find('.phx__history').text()).toContain('Renamed “loose.txt” to “new.txt”')
    // the folder now holds new.txt, not loose.txt
    const renamedXml = multi(entry(`${BASE}/`, { dir: true, perms: 'RGDNVCK' }), entry(`${BASE}/new.txt`, { id: 5 }))
    const base = h.handler
    h.handler = (c) => (c.method === 'PROPFIND' && c.url.endsWith('/Team%20A') ? Promise.resolve({ data: renamedXml }) : base(c))
    h.calls = []
    await undoBtn().trigger('click')
    await flushPromises()
    const mv = h.calls.find((c) => c.method === 'MOVE')
    expect(mv.url).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/new.txt')
    expect(mv.headers.Destination).toBe('https://nc.test/remote.php/dav/files/alice/Team%20A/loose.txt')
    expect(mv.headers.Overwrite).toBe('F')
    expect(w.find('[role=status]').text()).toContain('Undone')
    expect(undoBtn().attributes('disabled')).toBeDefined()
  })

  it('sort is one labelled control holding field and direction', async () => {
    const w = setup()
    await flushPromises()
    const sel = w.find('.phx__sort select')
    expect(w.find('.phx__sort').text()).toContain('Sort')
    expect(sel.findAll('option').map((o) => o.text())).toEqual(
      ['Name (A-Z)', 'Name (Z-A)', 'Newest Modified', 'Oldest Modified', 'Largest First', 'Smallest First'])
    await sel.setValue('name-desc')
    expect(w.findAll('.phx__name').map((n) => n.text())).toEqual(['Uploads', 'Docs', 'ro.txt', 'loose.txt'])
    expect(w.find('[aria-label="Ascending"]').exists()).toBe(false)
  })

  it('toolbar says Upload New File and the layout toggle uses icon + label', async () => {
    const w = setup()
    await flushPromises()
    expect(w.text()).toContain('Upload New File')
    const lb = w.findAll('.phx__layout-btn')
    expect(lb.map((b) => b.text())).toEqual(['Grid', 'List'])
    expect(lb.every((b) => b.find('svg').exists())).toBe(true)
    await lb[0].trigger('click')
    expect(w.find('.phx__items--grid').exists()).toBe(true)
  })

  it('Create New File sits between New folder and Upload, lists the home-card types in order, and creates in the open folder in a new tab', async () => {
    const axios = (await import('@nextcloud/axios')).default
    axios.post.mockReset()
    axios.post.mockResolvedValue({ data: { name: 'Minutes.docx', url: '/apps/files/files/91?dir=%2FTeam%20A%2FDocs&openfile=true' } })
    const tab = { closed: false, location: { href: '' }, close: vi.fn() }
    const w = setup({ rest: 'Docs', openTab: () => tab })
    await flushPromises()
    const bar = w.findAll('.phx__bar > .phx__btn, .phx__bar > .phx__newfile > .phx__btn').map((b) => b.text())
    expect(bar.slice(0, 3)).toEqual(['New folder', 'Create New File', 'Upload New File'])
    await w.find('.phx__newfile > .phx__btn').trigger('click')
    const items = w.findAll('.phx__newfile-item')
    expect(items.map((b) => b.text())).toEqual(['Document', 'Spreadsheet', 'Presentation', 'Drawing', 'Markdown', 'Text file'])
    expect(items.every((b) => b.find('.ph-icon').exists())).toBe(true)
    await items[0].trigger('click')
    expect(w.find('.phx__newfile-menu').exists()).toBe(false)
    const input = w.find('#phx-name')
    expect(input.element.value).toBe('Untitled document')
    await input.setValue('Minutes')
    await w.find('form.phx__dialog').trigger('submit')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/p/7/documents', { type: 'docx', name: 'Minutes', dir: 'Docs' })
    expect(tab.location.href).toBe('/apps/files/files/91?dir=%2FTeam%20A%2FDocs&openfile=true')
    expect(nav).not.toHaveBeenCalled()
    expect(w.find('form.phx__dialog').exists()).toBe(false)
  })

  it('a failed Create New File closes the blank tab and explains why', async () => {
    const axios = (await import('@nextcloud/axios')).default
    axios.post.mockReset()
    axios.post.mockRejectedValue({ response: { status: 503, data: { error: 'office_unavailable' } } })
    const tab = { closed: false, location: { href: '' }, close: vi.fn() }
    const w = setup({ openTab: () => tab })
    await flushPromises()
    await w.find('.phx__newfile > .phx__btn').trigger('click')
    await w.findAll('.phx__newfile-item')[1].trigger('click')
    await w.find('form.phx__dialog').trigger('submit')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/p/7/documents', { type: 'xlsx', name: 'Untitled spreadsheet' })
    expect(tab.close).toHaveBeenCalled()
    expect(w.find('.phx__err').text()).toBe('Office editing is not available right now.')
  })

  it('uploads from the root stay in the root', async () => {
    const w = setup()
    await flushPromises()
    const input = w.find('input[type=file]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'n.txt')] })
    await input.trigger('change')
    await flushPromises()
    const methods = h.calls.filter((c) => c.method !== 'PROPFIND' && c.method !== 'GET').map((c) => `${c.method} ${c.url.split('/Team%20A')[1]}`)
    expect(methods).toEqual(['PUT /n.txt'])
    expect(w.text()).toContain('Uploaded')
  })

  it('upload errors surface with a retry button', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    h.handler = (c) => (c.method === 'PUT' ? Promise.reject({ response: { status: 403 } }) : base(c))
    const input = w.find('input[type=file]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'n.txt')] })
    await input.trigger('change')
    await flushPromises()
    expect(w.find('.phx__uploads [role=alert]').text()).toContain("don't have permission")
    expect(w.text()).toContain('Retry')
  })

  it('a project with no shared folder shows an error, not an empty list', async () => {
    nav = vi.fn()
    h.handler = (cfg) => (cfg.method === 'GET' ? Promise.reject({ response: { status: 404 } }) : Promise.resolve({}))
    const w = mount(FileExplorer, { props: { projectId: 7, navigate: nav } })
    await flushPromises()
    expect(w.find('[role=alert]').text()).toContain('no shared folder')
  })

  // ---- upload safety, load ordering, move picker, dialog focus
  const pick = async (w, files) => {
    const input = w.find('input[type=file]')
    Object.defineProperty(input.element, 'files', { value: files, configurable: true })
    await input.trigger('change')
    await flushPromises()
  }
  const writes = () => h.calls.filter((c) => c.method !== 'PROPFIND' && c.method !== 'GET')
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }

  it('upload fails closed when the collision listing fails: nothing is sent', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    h.handler = (c) => (c.method === 'PROPFIND' ? Promise.reject({ response: { status: 500 } }) : base(c))
    await pick(w, [new File(['x'], 'loose.txt')])
    expect(writes()).toEqual([])
    expect(w.findAll('.phx__uploads [role=alert]')).toHaveLength(1)
  })

  it('a 412 on the PUT retries once under a new unique name', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    let puts = 0
    h.handler = (c) => (c.method === 'PUT' && puts++ === 0 ? Promise.reject({ response: { status: 412 } }) : base(c))
    await pick(w, [new File(['x'], 'n.txt')])
    const sent = writes().map((c) => decodeURIComponent(c.url.split('/Team%20A')[1]))
    expect(sent).toEqual(['/n.txt', '/n (2).txt'])
    expect(w.find('.phx__uploads').text()).toContain('n (2).txt')
    expect(w.text()).toContain('Uploaded')
  })

  it('a 412 that keeps coming shows the error after two retries', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    h.handler = (c) => (c.method === 'PUT' ? Promise.reject({ response: { status: 412 } }) : base(c))
    await pick(w, [new File(['x'], 'n.txt')])
    expect(writes()).toHaveLength(3)
    expect(w.find('.phx__uploads [role=alert]').text()).toContain('already exists')
  })

  it('uploads run three at a time and the folder is reloaded once afterwards', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    const gates = []
    let inFlight = 0
    let max = 0
    h.handler = (c) => {
      if (c.method !== 'PUT') return base(c)
      inFlight++
      max = Math.max(max, inFlight)
      const d = deferred()
      gates.push(d)
      return d.promise.then(() => { inFlight-- ; return {} })
    }
    const rootListings = () => h.calls.filter((c) => c.method === 'PROPFIND' && c.url.endsWith('/Team%20A')).length
    const before = rootListings()
    await pick(w, ['a', 'b', 'c', 'd', 'e'].map((n) => new File(['x'], n + '.txt')))
    expect(gates).toHaveLength(3)
    while (gates.length < 5 || inFlight) {
      gates.filter((g) => !g.done).forEach((g) => { g.done = true; g.resolve() })
      await flushPromises()
    }
    expect(max).toBe(3)
    expect(writes()).toHaveLength(5)
    expect(rootListings() - before).toBe(2) // the batch listing + the single reload
  })

  it('the folder shown is the last one asked for, however the listings arrive', async () => {
    const w = setup()
    await flushPromises()
    const gate = { Docs: deferred(), root: deferred() }
    h.handler = (c) => {
      if (c.method !== 'PROPFIND') return Promise.resolve({})
      return (c.url.endsWith('/Docs') ? gate.Docs : gate.root).promise
    }
    await w.setProps({ rest: 'Docs' })
    await w.setProps({ rest: '' })
    gate.root.resolve({ data: rootXml })
    await flushPromises()
    gate.Docs.resolve({ data: docsXml })
    await flushPromises()
    expect(w.text()).toContain('loose.txt')
    expect(w.text()).not.toContain('Plan.docx')
  })

  it('a move picker that cannot list says so and turns off Move here', async () => {
    const w = setup()
    await flushPromises()
    const base = h.handler
    h.handler = (c) => (c.method === 'PROPFIND' ? Promise.reject({ response: { status: 500 } }) : base(c))
    await w.find('[aria-label="Move loose.txt"]').trigger('click')
    await flushPromises()
    expect(w.find('[role=dialog] [role=alert]').text()).toContain("Couldn't open that folder")
    expect(w.find('button[type=submit]').attributes('disabled')).toBeDefined()
  })

  it('Escape closes the dialog and returns focus to the row button, but not while busy', async () => {
    const w = setup()
    w.unmount()
    nav = vi.fn()
    const base = h.handler
    const root = mount(FileExplorer, { props: { projectId: 7, navigate: nav }, attachTo: document.body })
    await flushPromises()
    const btn = root.find('[aria-label="Delete loose.txt"]')
    btn.element.focus()
    await btn.trigger('click')
    await flushPromises()
    expect(root.find('[role=dialog]').exists()).toBe(true)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    await nextTick()
    expect(root.find('[role=dialog]').exists()).toBe(false)
    expect(document.activeElement).toBe(root.find('[aria-label="Delete loose.txt"]').element)

    const hang = deferred()
    h.handler = (c) => (c.method === 'DELETE' ? hang.promise : base(c))
    await root.find('[aria-label="Delete loose.txt"]').trigger('click')
    await root.find('form').trigger('submit')
    await flushPromises()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(root.find('[role=dialog]').exists()).toBe(true)
    hang.resolve({})
    await flushPromises()
    root.unmount()
  })
})

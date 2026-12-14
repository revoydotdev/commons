// Project bar: a thin strip above Collectives, Talk and the Files viewer when the
// object on screen belongs to a project the user is a member of. Vanilla JS, no
// framework: it loads in three host apps and must stay small. Renders nothing on 404.
import { refFromLocation } from './context.js'
import { loadState } from '@nextcloud/initial-state'

const BAR_ID = 'projecthub-bar'
const BODY_CLASS = 'ph-has-bar'
const IN_PROJECT = 'ph-in-project'
let lastKey = null
let seq = 0
// Definitive answers per page lifetime: ctx object, or null = "not a project object".
// Transient failures (network, 5xx, bad JSON) are never stored.
const cache = new Map()
const inflight = new Map()
const RETRY_DELAYS = [1000, 3000, 10000]
let retryTimer = null
try {
  const tc = loadState('projecthub', 'talkContext')
  if (tc && tc.token) cache.set(`spreed:${tc.token}`, tc.context && tc.context.project ? tc.context : null)
} catch { /* non-Talk page */ }

// Resolves { ok: true, ctx } (ctx may be null) for a definitive answer, { ok: false } otherwise.
export function loadContext(app, ref, { fetch: doFetch = (...a) => window.fetch(...a) } = {}) {
  const root = (window.OC && window.OC.webroot) || ''
  const token = (window.OC && window.OC.requestToken) || document.head.getAttribute('data-requesttoken') || ''
  const url = `${root}/index.php/apps/projecthub/api/context?app=${encodeURIComponent(app)}&ref=${encodeURIComponent(ref)}`
  return Promise.resolve()
    .then(() => doFetch(url, { headers: { requesttoken: token, 'OCS-APIRequest': 'true', Accept: 'application/json' }, credentials: 'same-origin' }))
    .then((r) => {
      if (r.status === 404) return { ok: true, ctx: null }
      if (!r.ok) return { ok: false }
      return r.json().then((ctx) => ({ ok: true, ctx: ctx && ctx.project ? ctx : null }))
    })
    .catch(() => ({ ok: false }))
}

function currentTab(app, tabs) {
  const want = app === 'collectives' ? 'wiki' : app === 'spreed' ? 'chat' : 'files'
  return tabs.find((t) => t.key === want) ? want : ''
}

// The bar lives inside Nextcloud's own header, after the logo and before search,
// notifications and the user menu, so a project page has one top row, not two.
export function mountPoint(doc = document) {
  return doc.querySelector('#header .header-start') || doc.body
}

export function landingUrl() {
  const root = (window.OC && window.OC.webroot) || ''
  return `${root}/index.php/apps/projecthub/`
}

export function backLink(doc = document, href = landingUrl()) {
  const a = doc.createElement('a')
  a.className = 'ph-bar__back'
  a.href = href
  a.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg>'
  const label = doc.createElement('span')
  label.className = 'ph-bar__back-label'
  label.textContent = 'All Groups'
  a.appendChild(label)
  a.setAttribute('aria-label', 'Go back to all groups')
  return a
}

export function render(ctx, app) {
  remove()
  const nav = document.createElement('nav')
  nav.id = BAR_ID
  nav.setAttribute('aria-label', `${ctx.project.name} sections`)
  nav.appendChild(backLink())
  const name = document.createElement('a')
  name.className = 'ph-bar__name'
  name.href = ctx.project.url
  name.textContent = ctx.project.name
  nav.appendChild(name)
  const ul = document.createElement('ul')
  ul.className = 'ph-bar__tabs'
  const cur = currentTab(app, ctx.tabs)
  for (const t of ctx.tabs) {
    const li = document.createElement('li')
    const a = document.createElement('a')
    a.href = t.url
    a.textContent = t.label
    a.dataset.phTab = t.key
    if (t.key === cur) {
      a.className = 'ph-bar__tab ph-bar__tab--current'
      a.setAttribute('aria-current', 'page')
    } else {
      a.className = 'ph-bar__tab'
    }
    li.appendChild(a)
    ul.appendChild(li)
  }
  nav.appendChild(ul)
  mountPoint().appendChild(nav)
  document.body.classList.add(BODY_CLASS, IN_PROJECT, `ph-app-${app}`)
  if (app === 'collectives') hideSectionPages()
}

// "Docs & Files", "Schedule" and "To-dos" are seeded top-level wiki pages that the hub
// tabs supersede. In project context hide them from the page tree and recent pages.
// Hide only: nothing is deleted, and the pages stay reachable by URL.
const SECTION_PAGE = /\/apps\/collectives\/[^/]+\/(?:Docs-Files|Schedule|To-dos)-\d+\/?$/
let sectionObserver = null

const SECTION_HINT = /(?:Docs-Files|Schedule|To-dos)-/
const SECTION_CONTAINERS = '.page-list, .recent-pages-widget, [class*="recent"]'

export function sweepSectionPages(root = document) {
  const list = root.querySelectorAll(`:is(${SECTION_CONTAINERS}) a[href], a[href][class*="recent"]`)
  for (const a of list) {
    if (!SECTION_HINT.test(a.getAttribute('href'))) continue
    let path
    try { path = new URL(a.href, window.location.href).pathname } catch { continue }
    try { path = decodeURIComponent(path) } catch { continue }
    if (!SECTION_PAGE.test(path)) continue
    ;(a.closest('.page-list-drag-item') || a).classList.add('ph-hidden-page')
  }
}

function hideSectionPages() {
  sweepSectionPages()
  if (sectionObserver) return
  let queued = false
  sectionObserver = new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; sweepSectionPages() })
  })
  sectionObserver.observe(document.getElementById('content') || document.body, { childList: true, subtree: true })
}

function remove() {
  if (sectionObserver) { sectionObserver.disconnect(); sectionObserver = null }
  document.querySelectorAll('.ph-hidden-page').forEach((e) => e.classList.remove('ph-hidden-page'))
  const el = document.getElementById(BAR_ID)
  if (el) el.remove()
  document.body.classList.remove(BODY_CLASS, IN_PROJECT, 'ph-app-collectives', 'ph-app-spreed', 'ph-app-files')
}

function apply(ctx, app) {
  if (ctx && ctx.project) render(ctx, app)
  else remove()
}

function fetchContext(found, key, mine, attempt) {
  let p = inflight.get(key)
  if (!p) {
    p = loadContext(found.app, found.ref).finally(() => { inflight.delete(key) })
    inflight.set(key, p)
  }
  p.then((res) => {
    if (mine !== seq) return // a newer navigation superseded this lookup
    if (res.ok) {
      cache.set(key, res.ctx)
      apply(res.ctx, found.app)
      return
    }
    // Transient: keep whatever bar is on screen, allow the same key to be re-fetched.
    lastKey = null
    if (attempt < RETRY_DELAYS.length) {
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (mine !== seq) return
        lastKey = key
        fetchContext(found, key, mine, attempt + 1)
      }, RETRY_DELAYS[attempt])
    }
  })
}

function refresh() {
  const found = refFromLocation(window.location.pathname, window.location.search)
  const key = found ? `${found.app}:${found.ref}` : ''
  if (key === lastKey) return
  lastKey = key
  const mine = ++seq
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
  if (!found) {
    remove()
    return
  }
  if (cache.has(key)) {
    apply(cache.get(key), found.app)
    return
  }
  fetchContext(found, key, mine, 0)
}

// All three host apps are SPAs: watch client-side route changes too.
for (const fn of ['pushState', 'replaceState']) {
  const orig = window.history[fn]
  window.history[fn] = function (...args) {
    const out = orig.apply(this, args)
    window.dispatchEvent(new Event('ph:navigate'))
    return out
  }
}
window.addEventListener('ph:navigate', refresh)
window.addEventListener('popstate', refresh)
if (document.body) refresh()
else document.addEventListener('DOMContentLoaded', refresh)

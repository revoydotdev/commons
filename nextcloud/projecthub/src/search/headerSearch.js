// Header search that pops out and stays (ProjectHub 1.45.0).
//
// Nextcloud 34's header "search field" is a button: clicking it opens the unified-search
// dialog over the page. Here the spyglass instead slides out a real text field, anchored to
// its slot left of the notifications bell, and results appear in a drop-down below it as you
// type. The field stays until Escape, its close button, or a click elsewhere while it is
// empty. "Show all results" still opens Nextcloud's own dialog, with the query filled in,
// for its filters. Results come from the same OCS unified-search API the dialog uses.
//
// Small screens keep Nextcloud's stock behaviour, as do apps with their own in-page search
// (Files: the button opens a local filter bar there).

const MIN_CHARS = 2
const DEBOUNCE_MS = 250
const PER_PROVIDER = 5

const ocs = (path) => `${window.OC?.webroot ?? ''}/ocs/v2.php${path}`

/** A link we are willing to follow: http(s), same origin or absolute. Anything else (javascript:, data:) is dropped. */
export function safeHref(url, origin = window.location.origin) {
  if (typeof url !== 'string' || url === '') return null
  try {
    const u = new URL(url, origin)
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null
  } catch {
    return null
  }
}

/** Thumbnails load only from this server, so a result can never make the browser call elsewhere. */
export function safeThumb(url, origin = window.location.origin) {
  const href = safeHref(url, origin)
  return href && new URL(href).origin === origin ? href : null
}

/** Providers in Nextcloud's order (lower first), ties by name; in-app-only providers are skipped. */
export function orderProviders(providers) {
  return [...(providers || [])]
    .filter((p) => p && p.id)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name)))
}

export function debounce(fn, ms) {
  let t
  const wrapped = (...args) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), ms)
  }
  wrapped.cancel = () => clearTimeout(t)
  return wrapped
}

async function getJson(url, signal) {
  const res = await fetch(url, {
    signal,
    credentials: 'same-origin',
    headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  return body?.ocs?.data
}

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}

const t = (s, vars) => {
  // Placeholders are filled here, not by Nextcloud's t(), which HTML-escapes them (the text goes in via textContent)
  const out = window.t ? window.t('core', s) : s
  return vars ? out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : out
}

// One field per menu, built on the first spyglass click (see onSpyglassClick).
const mounted = new WeakMap()
// Set only while our own "Show all results" fallback clicks Nextcloud's button.
let bypass = false

export function mountHeaderSearch(menu) {
  if (!menu || !menu.querySelector('.unified-search-input__button')) return null
  if (mounted.has(menu)) return mounted.get(menu)
  menu.dataset.phSearch = '1'
  // Looked up each time: Vue re-renders the button (it swaps to a header icon on small screens).
  const btn = () => menu.querySelector('.unified-search-input__button, .unified-search-input button')

  const box = el('div', 'ph-search')
  box.setAttribute('role', 'search')
  box.hidden = true
  const input = el('input', 'ph-search__input')
  input.type = 'search'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = t('Search …')
  input.setAttribute('aria-label', t('Search'))
  input.setAttribute('aria-controls', 'ph-search-results')
  const close = el('button', 'ph-search__close', '×')
  close.type = 'button'
  close.setAttribute('aria-label', t('Close'))
  close.title = t('Close')
  box.append(input, close)

  const results = el('div', 'ph-search__results')
  results.id = 'ph-search-results'
  results.hidden = true
  results.setAttribute('aria-live', 'polite')

  menu.append(box, results)

  let providers = null
  let controller = null
  let lastQuery = ''

  const vue = () => searchVm(menu, 'showUnifiedSearch')

  function open() {
    box.hidden = false
    menu.classList.add('ph-search-open')
    btn()?.setAttribute('aria-expanded', 'true')
    requestAnimationFrame(() => input.focus())
    document.addEventListener('pointerdown', onOutside, true)
  }

  function closeAll() {
    controller?.abort()
    run.cancel()
    input.value = ''
    lastQuery = ''
    results.hidden = true
    results.replaceChildren()
    box.hidden = true
    menu.classList.remove('ph-search-open')
    btn()?.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', onOutside, true)
  }

  // Outside clicks hide the results; the field itself stays while it holds a query.
  function onOutside(event) {
    if (menu.contains(event.target)) return
    if (input.value.trim() === '') {
      closeAll()
    } else {
      results.hidden = true
    }
  }

  function showAll() {
    const q = input.value.trim()
    const v = vue()
    closeAll()
    if (v && 'showUnifiedSearch' in v) {
      v.queryText = q
      v.showUnifiedSearch = true
    } else {
      bypass = true
      try { btn()?.click() } finally { bypass = false }
    }
  }

  function footer() {
    const more = el('button', 'ph-search__all', t('Show all results'))
    more.type = 'button'
    more.addEventListener('click', showAll)
    return more
  }

  function status(text) {
    results.replaceChildren(el('p', 'ph-search__status', text), footer())
    results.hidden = false
  }

  function renderGroups(groups, pending) {
    const frag = document.createDocumentFragment()
    for (const g of groups) {
      if (!g.entries.length) continue
      const section = el('section', 'ph-search__group')
      section.append(el('h3', 'ph-search__group-name', g.name))
      const ul = el('ul', 'ph-search__list')
      for (const entry of g.entries) {
        const href = safeHref(entry.resourceUrl)
        if (!href) continue
        const li = el('li')
        const a = el('a', 'ph-search__item')
        a.href = href
        const thumb = safeThumb(entry.thumbnailUrl)
        if (thumb) {
          const img = el('img', 'ph-search__thumb' + (entry.rounded ? ' ph-search__thumb--round' : ''))
          img.src = thumb
          img.alt = ''
          img.loading = 'lazy'
          img.addEventListener('error', () => img.remove())
          a.append(img)
        } else {
          const icon = el('span', 'ph-search__icon')
          if (typeof entry.icon === 'string' && /^icon-[\w-]+$/.test(entry.icon)) icon.classList.add(entry.icon)
          a.append(icon)
        }
        const text = el('span', 'ph-search__text')
        text.append(el('span', 'ph-search__title', entry.title || ''))
        if (entry.subline) text.append(el('span', 'ph-search__subline', entry.subline))
        a.append(text)
        li.append(a)
        ul.append(li)
      }
      if (ul.children.length) {
        section.append(ul)
        frag.append(section)
      }
    }
    if (!frag.childNodes.length) {
      frag.append(el('p', 'ph-search__status', pending ? t('Searching …') : t('No results for {query}', { query: lastQuery })))
    } else if (pending) {
      frag.append(el('p', 'ph-search__status ph-search__status--more', t('Searching …')))
    }
    frag.append(footer())
    results.replaceChildren(frag)
    results.hidden = false
  }

  async function search(query) {
    controller?.abort()
    lastQuery = query
    if (query.length < MIN_CHARS) {
      results.hidden = true
      results.replaceChildren()
      return
    }
    controller = new AbortController()
    const { signal } = controller
    status(t('Searching …'))
    try {
      if (!providers) {
        const from = encodeURIComponent(window.location.pathname + window.location.search)
        providers = orderProviders(await getJson(ocs(`/search/providers?from=${from}`), signal))
      }
      const groups = providers.map((p) => ({ name: p.name, entries: [] }))
      let left = providers.length
      const from = encodeURIComponent(window.location.pathname + window.location.search)
      await Promise.all(providers.map(async (p, i) => {
        try {
          const data = await getJson(ocs(`/search/providers/${encodeURIComponent(p.id)}/search?term=${encodeURIComponent(query)}&limit=${PER_PROVIDER}&from=${from}`), signal)
          groups[i].entries = Array.isArray(data?.entries) ? data.entries : []
        } catch (e) {
          if (signal.aborted) throw e
        } finally {
          left--
          if (!signal.aborted) renderGroups(groups, left > 0)
        }
      }))
    } catch (e) {
      if (!signal.aborted) status(t('Search failed. Try again.'))
    }
  }

  const run = debounce(search, DEBOUNCE_MS)

  input.addEventListener('input', () => run(input.value.trim()))
  input.addEventListener('focus', () => {
    if (results.childNodes.length) results.hidden = false
  })

  // Arrow keys move through results; Enter opens the highlighted (or first) one; Escape closes.
  box.addEventListener('keydown', onKey)
  results.addEventListener('keydown', onKey)
  function onKey(event) {
    const links = [...results.querySelectorAll('a.ph-search__item, .ph-search__all')]
    const idx = links.indexOf(document.activeElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      closeAll()
      btn()?.focus()
    } else if (event.key === 'ArrowDown' && links.length) {
      event.preventDefault()
      links[Math.min(idx + 1, links.length - 1)].focus()
    } else if (event.key === 'ArrowUp' && links.length) {
      event.preventDefault()
      if (idx <= 0) input.focus()
      else links[idx - 1].focus()
    } else if (event.key === 'Enter' && event.target === input) {
      event.preventDefault()
      run.cancel()
      const first = results.querySelector('a.ph-search__item')
      if (first && lastQuery === input.value.trim()) first.click()
      else search(input.value.trim())
    }
  }

  close.addEventListener('click', () => {
    closeAll()
    btn()?.focus()
  })

  function spyglass() {
    if (box.hidden) open()
    else input.focus()
  }

  const api = { open, close: closeAll, search, spyglass }
  mounted.set(menu, api)
  return api
}

// The element's __vue__ is a wrapper around Nextcloud's UnifiedSearch component (NC 34), so
// look at it and then its direct children for the instance that owns `key`.
export function searchVm(menu, key) {
  const vm = menu?.__vue__
  return vm && key in vm ? vm : vm?.$children?.find((c) => key in c) ?? null
}

// Nothing is observed or built until the spyglass is used: one capture listener on the
// document intercepts its click, then mounts the field for that menu. Apps with their own
// in-page search (supportsLocalSearch) and small screens keep Nextcloud's stock button.
let listening = false

function onSpyglassClick(event) {
  if (bypass) return
  if (!(event.target instanceof Element)) return
  const button = event.target.closest('.unified-search-input__button')
  const menu = button?.closest('#header .unified-search-menu')
  if (!menu || menu.querySelector('.unified-search-input--mobile')) return
  if (searchVm(menu, 'supportsLocalSearch')?.supportsLocalSearch) return
  event.preventDefault()
  event.stopImmediatePropagation()
  mountHeaderSearch(menu)?.spyglass()
}

export function init() {
  if (listening) return
  listening = true
  document.addEventListener('click', onSpyglassClick, true)
}

if (typeof window !== 'undefined' && !import.meta.env?.VITEST) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
}

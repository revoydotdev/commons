// Minimal client router for /p/{id}/<tab>[/<rest>] (History API, no dependency).
// The server serves the same page for every tab URL, so deep links and reloads work.

/** In-hub tabs that render inside the shell. wiki and chat leave the hub (siloed host apps). */
export const HUB_TABS = ['files', 'todos', 'board', 'schedule']

/**
 * @param {string} pathname  location.pathname
 * @param {number|string} id project (collective) id
 * @returns {{tab: string, rest: string, base: string}|null} null when the path is not under this project
 */
export function parseRoute(pathname, id) {
  const m = new RegExp(`^(.*?/apps/projecthub/p/${id})(?:/([a-z]+)(?:/(.*))?)?/?$`).exec(pathname)
  if (!m) return null
  const tab = m[2] && HUB_TABS.includes(m[2]) ? m[2] : m[2] ? '' : 'home'
  if (tab === '') return null
  return { tab, rest: m[3] ? decodeURIComponent(m[3]) : '', base: m[1] }
}

/** URL of a tab under a project base (the path up to and including the id). */
export function tabUrl(base, tab, rest = '') {
  if (tab === 'home') return base
  return `${base}/${tab}${rest ? '/' + rest.split('/').map(encodeURIComponent).join('/') : ''}`
}

/**
 * Click handler helper: returns the route for an <a> that stays inside this
 * project's hub tabs, or null (external link, modified click, other project).
 */
export function routeForAnchor(a, ev, id, origin = window.location.origin) {
  if (!a || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return null
  if (a.target && a.target !== '_self') return null
  let url
  try {
    url = new URL(a.getAttribute('href') || '', origin)
  } catch {
    return null
  }
  if (url.origin !== origin) return null
  const route = parseRoute(url.pathname, id)
  return route ? { ...route, search: url.search, hash: url.hash } : null
}

// Works out which app object the page shows, as {app, ref} for GET /api/context.
// Pure, so it can be unit tested without a DOM.

/** @param {string} pathname @param {string} search  (location.search) */
export function refFromLocation(pathname, search = '') {
  // Collectives: /apps/collectives/<slug>-<id>[/<page path>]
  let m = /\/apps\/collectives\/([^/]+)/.exec(pathname)
  if (m) {
    const id = /-(\d+)$/.exec(decodeURIComponent(m[1]))
    return id ? { app: 'collectives', ref: id[1] } : null
  }
  // Talk: /call/<token>
  m = /\/call\/([A-Za-z0-9]+)/.exec(pathname)
  if (m) return { app: 'spreed', ref: m[1] }
  // Files (and the Viewer / Collabora modal opened from it): the directory in ?dir=
  if (/\/apps\/files\//.test(pathname)) {
    const dir = new URLSearchParams(search).get('dir')
    if (dir && dir !== '/') return { app: 'files', ref: dir }
  }
  return null
}

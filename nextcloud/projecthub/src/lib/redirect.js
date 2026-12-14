// Pure logic for the Collectives -> Project Home redirect. No DOM access here.

const LANDING = /^(.*?)\/apps\/collectives\/([^/]+)\/?$/

// Matches only /apps/collectives/{Slug}-{id} (optional webroot or /index.php
// prefix, optional trailing slash). Returns the numeric id string, or null.
export function parseCollectivesLanding(pathname) {
  const m = LANDING.exec(String(pathname || ''))
  if (!m) return null
  const seg = m[2]
  const dash = seg.lastIndexOf('-')
  if (dash < 0) return null
  const id = seg.slice(dash + 1)
  return /^\d+$/.test(id) ? id : null
}

export function wikiFlagKey(id) {
  return 'projecthub.wiki.' + id
}

// True when the ?ph=wiki escape hatch is present or the session flag was set.
function isWikiEscape({ search = '', hasWikiFlag = false } = {}) {
  if (hasWikiFlag) return true
  try {
    return new URLSearchParams(search).get('ph') === 'wiki'
  } catch (e) {
    return false
  }
}

export function shouldRedirect({ pathname, search = '', hasWikiFlag = false } = {}) {
  if (parseCollectivesLanding(pathname) === null) return false
  return !isWikiEscape({ search, hasWikiFlag })
}

export function projectHomePath(id) {
  return '/apps/projecthub/p/' + id
}

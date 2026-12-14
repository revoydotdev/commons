import { generateUrl } from '@nextcloud/router'
import { parseCollectivesLanding, shouldRedirect, projectHomePath, wikiFlagKey } from './lib/redirect.js'

;(function () {
  try {
    const loc = window.location
    const id = parseCollectivesLanding(loc.pathname)
    if (id === null) return
    // The server passes ?ph=wiki as initial state too: Collectives may already have removed the
    // query string from the URL by the time this deferred script runs.
    // The state is only ever provided as true, so its element being present is the flag.
    const served = document.getElementById('initial-state-projecthub-wikiLanding') !== null
    const wikiParam = served || new URLSearchParams(loc.search).get('ph') === 'wiki'
    let flag = false
    try {
      // ?ph=wiki also sticks for the session so in-app navigation back to the landing stays on the wiki.
      if (wikiParam) sessionStorage.setItem(wikiFlagKey(id), '1')
      // Mirrored as a session cookie for the nginx landing redirect, which cannot see sessionStorage.
      if (wikiParam) document.cookie = 'ph_wiki_' + id + '=1; path=/cloud; secure; samesite=lax'
      flag = sessionStorage.getItem(wikiFlagKey(id)) === '1'
    } catch (e) {
      flag = false
    }
    if (!shouldRedirect({ pathname: loc.pathname, search: loc.search, hasWikiFlag: flag || wikiParam })) return
    window.location.replace(generateUrl(projectHomePath(id)))
  } catch (e) {
    // Never block the Collectives page on a redirect failure.
  }
})()

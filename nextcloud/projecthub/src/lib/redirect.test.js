import { describe, it, expect } from 'vitest'
import {
  parseCollectivesLanding,
  shouldRedirect,
  projectHomePath,
  wikiFlagKey,
} from './redirect.js'

describe('parseCollectivesLanding', () => {
  it('matches the landing page and returns the trailing id', () => {
    expect(parseCollectivesLanding('/apps/collectives/Foo-12')).toBe('12')
    expect(parseCollectivesLanding('/apps/collectives/Foo-12/')).toBe('12')
    expect(parseCollectivesLanding('/apps/collectives/Foo-Bar-7')).toBe('7')
  })

  it('accepts an index.php webroot prefix', () => {
    expect(parseCollectivesLanding('/nextcloud/index.php/apps/collectives/Foo-3/')).toBe('3')
  })

  it('rejects a page segment under the collective', () => {
    expect(parseCollectivesLanding('/apps/collectives/Foo-12/Some%20Page')).toBe(null)
    expect(parseCollectivesLanding('/apps/collectives/Foo-12/a/b')).toBe(null)
  })

  it('rejects the bare app root and non-numeric slugs', () => {
    expect(parseCollectivesLanding('/apps/collectives')).toBe(null)
    expect(parseCollectivesLanding('/apps/collectives/')).toBe(null)
    expect(parseCollectivesLanding('/apps/collectives/NoId')).toBe(null)
    expect(parseCollectivesLanding('/apps/files/Foo-12')).toBe(null)
    expect(parseCollectivesLanding(undefined)).toBe(null)
  })
})

describe('shouldRedirect', () => {
  const pathname = '/apps/collectives/Foo-12'

  it('redirects a plain landing', () => {
    expect(shouldRedirect({ pathname, search: '', hasWikiFlag: false })).toBe(true)
  })

  it('lets ?ph=wiki through (escape hatch)', () => {
    expect(shouldRedirect({ pathname, search: '?ph=wiki', hasWikiFlag: false })).toBe(false)
  })

  it('lets through when the session flag is set', () => {
    expect(shouldRedirect({ pathname, search: '', hasWikiFlag: true })).toBe(false)
  })

  it('ignores other ph values', () => {
    expect(shouldRedirect({ pathname, search: '?ph=other', hasWikiFlag: false })).toBe(true)
  })

  it('never redirects a page segment', () => {
    expect(shouldRedirect({ pathname: '/apps/collectives/Foo-12/Page', search: '' })).toBe(false)
  })
})

describe('helpers', () => {
  it('builds the project home path and flag key', () => {
    expect(projectHomePath('12')).toBe('/apps/projecthub/p/12')
    expect(wikiFlagKey('12')).toBe('projecthub.wiki.12')
  })
})

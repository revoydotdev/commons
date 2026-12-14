// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ProjectTabs from './ProjectTabs.vue'
import { backLink, mountPoint, render } from '../bar/bar.js'

function header() {
  document.body.innerHTML = '<header id="header"><div class="header-start"><a id="nextcloud"></a></div><div class="header-end"><div id="unified-search"></div></div></header>'
}

const ctx = {
  project: { id: 7, name: 'Data Centers', url: '/p/7' },
  tabs: [{ key: 'home', label: 'Home', url: '/p/7' }, { key: 'chat', label: 'Talk', url: '/call/x' }],
}

afterEach(() => { document.body.innerHTML = '' })

describe('project bar in the Nextcloud header', () => {
  it('mounts after the logo inside header-start, back link first, then the name', () => {
    header()
    render(ctx, 'spreed')
    const start = document.querySelector('#header .header-start')
    const bar = start.querySelector('#projecthub-bar')
    expect(bar).not.toBeNull()
    expect(start.firstElementChild.id).toBe('nextcloud')
    expect(bar.children[0].className).toBe('ph-bar__back')
    expect(bar.children[0].textContent).toBe('All Groups')
    expect(bar.children[1].textContent).toBe('Data Centers')
    expect(bar.querySelector('[aria-current="page"]').dataset.phTab).toBe('chat')
    // Search, notifications and the user menu stay where they are.
    expect(document.querySelector('#header .header-end #unified-search')).not.toBeNull()
  })

  it('falls back to body when there is no header', () => {
    expect(mountPoint()).toBe(document.body)
  })

  it('back link goes to the ProjectHub home', () => {
    expect(backLink(document).getAttribute('href')).toMatch(/\/apps\/projecthub\/$/)
  })

  it('ProjectTabs teleports the same strip into the header', () => {
    header()
    const w = mount(ProjectTabs, {
      props: { project: { name: 'Data Centers', landingUrl: '/cloud/apps/projecthub/' }, tabs: ctx.tabs, current: 'home' },
      attachTo: document.body,
    })
    const bar = document.querySelector('#header .header-start #projecthub-bar')
    expect(bar).not.toBeNull()
    expect(bar.querySelector('.ph-bar__back').getAttribute('href')).toBe('/cloud/apps/projecthub/')
    expect(bar.querySelector('.ph-bar__name').textContent).toBe('Data Centers')
    w.unmount()
  })
})

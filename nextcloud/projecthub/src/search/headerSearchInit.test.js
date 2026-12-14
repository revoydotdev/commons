// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { init } from './headerSearch.js'

describe('init is lazy', () => {
  it('observes nothing and builds nothing until the spyglass is clicked', () => {
    document.body.innerHTML = '<header id="header"></header>'
    const spy = vi.spyOn(MutationObserver.prototype, 'observe')
    init()
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    const menu = document.createElement('div')
    menu.className = 'unified-search-menu'
    menu.innerHTML = '<button type="button" class="unified-search-input__button">Search</button>'
    document.getElementById('header').appendChild(menu)
    expect(menu.dataset.phSearch).toBeUndefined()
    menu.querySelector('button').click()
    expect(menu.dataset.phSearch).toBe('1')
    expect(menu.querySelector('.ph-search').hidden).toBe(false)
    document.body.innerHTML = ''
  })
})

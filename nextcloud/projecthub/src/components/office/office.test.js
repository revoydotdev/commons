import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const h = vi.hoisted(() => ({ get: null, post: null }))
vi.mock('@nextcloud/initial-state', () => ({ loadState: () => ({ id: 7 }) }))
vi.mock('@nextcloud/axios', () => ({ default: { get: (...a) => h.get(...a), post: (...a) => h.post(...a) } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))

import CreateFileCard from './CreateFileCard.vue'
import { errorMessage, ERROR_TEXT, OFFICE_TYPES } from './officeApi.js'


beforeEach(() => {
  h.get = vi.fn(() => Promise.resolve({ data: { recent: [] } }))
  h.post = vi.fn()
})

describe('CreateFileCard', () => {
  const tiles = (w) => w.findAll('.ph-create__tile')

  it('is headed Create New File and offers one labelled button per type', () => {
    const w = mount(CreateFileCard, { props: { projectId: 7 } })
    expect(w.find('h3').text()).toBe('Create New File')
    expect(w.find('section').attributes('aria-labelledby')).toBe(w.find('h3').attributes('id'))
    expect(tiles(w).map((t) => t.text())).toEqual(['Document', 'Spreadsheet', 'Presentation', 'Drawing', 'Markdown', 'Text file'])
    expect(tiles(w).every((t) => t.element.tagName === 'BUTTON')).toBe(true)
    expect(OFFICE_TYPES.map((t) => t.type)).toEqual(['docx', 'xlsx', 'pptx', 'odg', 'md', 'txt'])
  })

  it('creates the picked type with the typed name and opens the returned url', async () => {
    h.post = vi.fn(() => Promise.resolve({ data: { name: 'Plan.xlsx', type: 'xlsx', url: '/f?openfile=true' } }))
    const open = vi.fn()
    const w = mount(CreateFileCard, { props: { projectId: 7, open } })
    await tiles(w)[1].trigger('click')
    expect(tiles(w)[1].attributes('aria-pressed')).toBe('true')
    await w.find('input').setValue('Plan')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.post).toHaveBeenCalledWith('/apps/projecthub/p/7/documents', { type: 'xlsx', name: 'Plan' })
    expect(open.mock.calls[0][0]).toBe('/f?openfile=true')
  })

  it.each(OFFICE_TYPES.map((t) => [t.type]))('tile %s posts its own type', async (type) => {
    h.post = vi.fn(() => Promise.resolve({ data: { url: '/x' } }))
    const w = mount(CreateFileCard, { props: { projectId: 7, open: vi.fn() } })
    await w.find(`[data-type="${type}"]`).trigger('click')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(h.post.mock.calls[0][1].type).toBe(type)
  })

  it.each(Object.keys(ERROR_TEXT))('shows text for error %s and does not navigate', async (code) => {
    h.post = vi.fn(() => Promise.reject({ response: { data: { error: code } } }))
    const open = vi.fn()
    const w = mount(CreateFileCard, { props: { projectId: 7, open } })
    await tiles(w)[0].trigger('click')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role=alert]').text()).toBe(ERROR_TEXT[code])
    expect(open).not.toHaveBeenCalled()
  })

  it('Escape cancels the name prompt', async () => {
    const w = mount(CreateFileCard, { props: { projectId: 7 } })
    await tiles(w)[0].trigger('click')
    expect(w.find('form').exists()).toBe(true)
    await w.find('section').trigger('keydown', { key: 'Escape' })
    expect(w.find('form').exists()).toBe(false)
  })

  it('unknown error falls back to the generic message', () => {
    expect(errorMessage({})).toBe(ERROR_TEXT.create_failed)
  })
})

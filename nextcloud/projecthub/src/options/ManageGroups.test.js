import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const state = {}
vi.mock('@nextcloud/initial-state', () => ({
  loadState: (app, key, fallback) => (key in state ? state[key] : fallback),
}))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
vi.mock('./api.js', () => ({
  saveOption: vi.fn(),
  fetchOptions: vi.fn(),
  saveAdminGroup: vi.fn(),
  createCategory: vi.fn(),
  renameCategory: vi.fn(),
  deleteCategory: vi.fn(),
}))
vi.mock('./sync.js')

import { saveAdminGroup, createCategory, renameCategory, deleteCategory } from './api.js'
import OptionsApp from './OptionsApp.vue'

const CATS = [
  { key: 'hubs', label: 'Regional Hubs' },
  { key: 'working-groups', label: 'Working Groups' },
  { key: 'other', label: 'Other groups' },
  { key: 'empty-one', label: 'Empty One' },
]
const adminGroups = () => [
  { id: 2, name: 'Zeta Hub', category: 'hubs', archived: false },
  { id: 1, name: 'Africa Hub', category: 'hubs', archived: false },
  { id: 3, name: 'Old Project', category: 'other', archived: true },
]

async function mountApp({ admin = true, section = 'manage' } = {}) {
  state.isAdmin = admin
  state.categories = CATS.map((c) => ({ ...c }))
  state.adminGroups = admin ? adminGroups() : []
  state.groups = []
  state.section = section
  const w = mount(OptionsApp, { attachTo: document.body })
  await flushPromises()
  return w
}
const row = (w, id) => w.find(`li[data-group="${id}"]`)
const cat = (w, key) => w.find(`section[data-category="${key}"]`)

describe('Manage groups', () => {
  beforeEach(() => {
    for (const f of [saveAdminGroup, createCategory, renameCategory, deleteCategory]) f.mockReset()
    document.body.innerHTML = ''
  })

  it('is not a Notifications tab (it has its own home-page button) and renders for admins on /options/manage', async () => {
    const a = await mountApp({ section: 'notifications' })
    expect(a.findAll('a').some((x) => x.text() === 'Manage groups')).toBe(false)
    a.unmount()
    const m = await mountApp({ section: 'manage' })
    expect(m.find('.ph-manage').exists()).toBe(true)
    m.unmount()
    const n = await mountApp({ admin: false, section: 'notifications' })
    expect(n.findAll('a').some((x) => x.text() === 'Manage groups')).toBe(false)
    n.unmount()
  })

  it('does not render the manage view for a non-admin even if the section is forced', async () => {
    const w = await mountApp({ admin: false, section: 'manage' })
    expect(w.find('.ph-manage').exists()).toBe(false)
    w.unmount()
  })

  it('renders groups by category in category order, empty categories included, archived marked', async () => {
    const w = await mountApp()
    const heads = w.findAll('.ph-manage__cat h2').map((h) => h.text())
    expect(heads).toEqual(['Regional Hubs', 'Working Groups', 'Other groups', 'Empty One'])
    expect(cat(w, 'hubs').findAll('.ph-options__name').map((n) => n.text())).toEqual(['Africa Hub', 'Zeta Hub'])
    expect(cat(w, 'working-groups').text()).toContain('No groups in this category')
    expect(row(w, 3).text()).toContain('Archived')
    w.unmount()
  })

  it('renames a group inline and shows per-system status, including a failure', async () => {
    saveAdminGroup.mockResolvedValue({
      group: { id: 1, name: 'Board of Directors', category: 'hubs', archived: false },
      renamed: { collective: 'ok', groupfolder: 'ok', talk: 'error', deck: 'ok', calendar: 'skipped' },
    })
    const w = await mountApp()
    await row(w, 1).find('[data-action="rename-group"]').trigger('click')
    const input = row(w, 1).find('input[type="text"]')
    expect(input.element.value).toBe('Africa Hub')
    await input.setValue('  Board of Directors  ')
    await row(w, 1).find('form').trigger('submit')
    await flushPromises()
    expect(saveAdminGroup).toHaveBeenCalledWith(1, { name: 'Board of Directors' })
    expect(row(w, 1).text()).toContain('Board of Directors')
    expect(row(w, 1).find('[data-system="talk"]').attributes('data-status')).toBe('error')
    expect(row(w, 1).text()).toContain('Renamed with problems')
    w.unmount()
  })

  it('rejects an empty or slashed name without calling the API', async () => {
    const w = await mountApp()
    await row(w, 1).find('[data-action="rename-group"]').trigger('click')
    await row(w, 1).find('input[type="text"]').setValue('a/b')
    await row(w, 1).find('form').trigger('submit')
    await flushPromises()
    expect(saveAdminGroup).not.toHaveBeenCalled()
    expect(w.text()).toContain('cannot contain a slash')
    w.unmount()
  })

  it('moves a group by changing its category select', async () => {
    saveAdminGroup.mockResolvedValue({ group: { id: 1, name: 'Africa Hub', category: 'empty-one', archived: false }, renamed: null })
    const w = await mountApp()
    await row(w, 1).find('select').setValue('empty-one')
    await flushPromises()
    expect(saveAdminGroup).toHaveBeenCalledWith(1, { category: 'empty-one' })
    expect(cat(w, 'empty-one').text()).toContain('Africa Hub')
    expect(cat(w, 'hubs').text()).not.toContain('Africa Hub')
    w.unmount()
  })

  it('reverts the move and shows the server reason when it fails', async () => {
    saveAdminGroup.mockRejectedValue({ response: { data: { error: 'forbidden' } } })
    const w = await mountApp()
    await row(w, 1).find('select').setValue('other')
    await flushPromises()
    expect(cat(w, 'hubs').text()).toContain('Africa Hub')
    expect(w.text()).toContain('Only global admins')
    w.unmount()
  })

  it('creates a category', async () => {
    createCategory.mockResolvedValue({ categories: [...CATS, { key: 'new-thing', label: 'New Thing' }] })
    const w = await mountApp()
    await w.find('#ph-new-category').setValue('New Thing')
    await w.find('.ph-manage__new').trigger('submit')
    await flushPromises()
    expect(createCategory).toHaveBeenCalledWith('New Thing')
    expect(w.findAll('.ph-manage__cat h2').map((h) => h.text())).toContain('New Thing')
    w.unmount()
  })

  it('renames a category (label only)', async () => {
    renameCategory.mockResolvedValue({ categories: CATS.map((c) => (c.key === 'hubs' ? { ...c, label: 'Hubs & Regions' } : c)) })
    const w = await mountApp()
    await cat(w, 'hubs').find('[data-action="rename-category"]').trigger('click')
    await cat(w, 'hubs').find('input[type="text"]').setValue('Hubs & Regions')
    await cat(w, 'hubs').find('form').trigger('submit')
    await flushPromises()
    expect(renameCategory).toHaveBeenCalledWith('hubs', 'Hubs & Regions')
    expect(cat(w, 'hubs').find('h2').text()).toBe('Hubs & Regions')
    w.unmount()
  })

  it('offers delete only on empty, non-default categories and removes them', async () => {
    deleteCategory.mockResolvedValue({ categories: CATS.filter((c) => c.key !== 'empty-one') })
    const w = await mountApp()
    expect(cat(w, 'hubs').find('[data-action="delete-category"]').exists()).toBe(false)
    expect(cat(w, 'empty-one').find('[data-action="delete-category"]').exists()).toBe(true)
    await cat(w, 'empty-one').find('[data-action="delete-category"]').trigger('click')
    await flushPromises()
    expect(deleteCategory).toHaveBeenCalledWith('empty-one')
    expect(cat(w, 'empty-one').exists()).toBe(false)
    w.unmount()
  })
})

import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('@nextcloud/router', () => ({
  generateUrl: (p) => p,
}))
vi.mock('../api.js', () => ({
  fetchMemberCandidates: vi.fn(),
  addMembers: vi.fn(),
  fetchProjectMembers: vi.fn(),
  removeMembers: vi.fn(),
  fetchParticipation: vi.fn(),
  requestParticipation: vi.fn(),
  stepBackParticipation: vi.fn(),
}))

import ProjectHeader from './ProjectHeader.vue'

const base = { id: 7, name: 'Podcast', members: [], memberTotal: 0 }

describe('ProjectHeader members card', () => {
  it('shows a Members heading', () => {
    const w = mount(ProjectHeader, { props: { project: base } })
    const h = w.find('.ph-header__members h3')
    expect(h.exists()).toBe(true)
    expect(h.text()).toBe('Members')
  })

  it('hides Add New Members when canManageMembers is absent or false', () => {
    const absent = mount(ProjectHeader, { props: { project: base } })
    expect(absent.findAll('button').some((b) => b.text() === 'Add New Members')).toBe(false)
    const off = mount(ProjectHeader, { props: { project: { ...base, canManageMembers: false } } })
    expect(off.findAll('button').some((b) => b.text() === 'Add New Members')).toBe(false)
  })

  it('shows Add New Members when canManageMembers is true', () => {
    const w = mount(ProjectHeader, { props: { project: { ...base, canManageMembers: true } } })
    const btn = w.findAll('button').find((b) => b.text() === 'Add New Members')
    expect(btn).toBeDefined()
    expect(btn.classes()).toContain('ph-btn')
  })

  it('shows Add New Members, but not Manage Members, to a chair (canAddMembers only)', () => {
    const w = mount(ProjectHeader, { props: { project: { ...base, canAddMembers: true } } })
    const labels = w.findAll('button').map((b) => b.text())
    expect(labels).toContain('Add New Members')
    expect(labels).not.toContain('Manage Members')
    const off = mount(ProjectHeader, { props: { project: { ...base, canAddMembers: false } } })
    expect(off.findAll('button').some((b) => b.text() === 'Add New Members')).toBe(false)
  })

  it('shows Manage Members only to admins and opens the dialog', async () => {
    const off = mount(ProjectHeader, { props: { project: base } })
    expect(off.findAll('button').some((b) => b.text() === 'Manage Members')).toBe(false)
    const w = mount(ProjectHeader, { props: { project: { ...base, canManageMembers: true } } })
    const btn = w.findAll('button').find((b) => b.text() === 'Manage Members')
    expect(btn).toBeDefined()
    await btn.trigger('click')
    expect(w.find('#ph-mmd-title').exists()).toBe(true)
    w.unmount()
  })

  it('shows Chair, Active and (when sent) Observers rows', () => {
    const m = (uid) => ({ uid, displayName: uid.toUpperCase() })
    const tiers = { active: { members: [m('a'), m('c')], total: 2 }, observers: { members: [m('d')], total: 1 } }
    const w = mount(ProjectHeader, { props: { project: { ...base, chairs: [m('b')], tiers } } })
    const titles = w.findAll('.ph-header__group-title').map((t) => t.text())
    expect(titles).toEqual(['Chair', 'Active', 'Observers'])
    const groups = w.findAll('.ph-header__group')
    expect(groups[0].findAll('img, [role="img"]').map((e) => e.attributes('title'))).toEqual(['B'])
    expect(groups[1].findAll('img, [role="img"]').map((e) => e.attributes('title'))).toEqual(['A', 'C'])
    expect(groups[2].findAll('img, [role="img"]').map((e) => e.attributes('title'))).toEqual(['D'])
    expect(groups[1].find('[role="group"]').attributes('aria-label')).toBe('2 active members')
    for (const g of groups) expect(g.find(`#${g.attributes('aria-labelledby')}`).exists()).toBe(true)
  })

  it('pluralises Chairs when there is more than one', () => {
    const m = (uid) => ({ uid, displayName: uid.toUpperCase() })
    const w = mount(ProjectHeader, { props: { project: { ...base, chairs: [m('a'), m('b')] } } })
    expect(w.findAll('.ph-header__group-title')[0].text()).toBe('Chairs')
  })

  it('hides the chairs row with no chairs, and Observers when the server sends none (non-admins)', () => {
    const w = mount(ProjectHeader, { props: { project: { ...base, tiers: { active: { members: [], total: 0 }, observers: null } } } })
    expect(w.findAll('.ph-header__group-title').map((t) => t.text())).toEqual(['Active'])
    expect(w.text()).toContain('No active members yet.')
  })
})

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
const api = vi.hoisted(() => ({
  fetchParticipation: vi.fn(),
  requestParticipation: vi.fn(),
  stepBackParticipation: vi.fn(),
}))
vi.mock('../api.js', () => ({
  fetchMemberCandidates: vi.fn(),
  addMembers: vi.fn(),
  fetchProjectMembers: vi.fn(),
  removeMembers: vi.fn(),
  ...api,
}))

import ProjectHeader from './ProjectHeader.vue'

const base = { id: 7, name: 'Podcast', members: [], memberTotal: 0 }
const mountAs = async (myTier, extra = {}) => {
  const w = mount(ProjectHeader, { props: { project: { ...base, myTier, ...extra.project }, me: extra.me ?? null } })
  await flushPromises()
  return w
}
const button = (w, text) => w.findAll('button').find((b) => b.text() === text)

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchParticipation.mockResolvedValue({ tier: 'observer', status: 'none' })
  api.requestParticipation.mockResolvedValue({ success: true, status: 'active', changed: true, notified: 2 })
  api.stepBackParticipation.mockResolvedValue({ status: 'observing', changed: true })
})

describe('ProjectHeader: Change My Status', () => {
  it('sits first in the top row, with Notifications to its right', async () => {
    const w = await mountAs('observer')
    const nav = w.find('.ph-header__nav')
    const first = nav.element.firstElementChild
    expect(first.textContent.trim()).toBe('Change My Status to Active')
    // NotifyMenu is the nav's last child (it renders nothing here without its API).
    expect(nav.findComponent({ name: 'NotifyMenu' }).exists()).toBe(true)
    expect(w.find('.ph-header__members .ph-participate').exists()).toBe(false)
  })

  it('moves the viewer between the Active and Observers rows', async () => {
    const tiers = { active: { members: [{ uid: 'zo', displayName: 'Zo' }], total: 1 }, observers: { members: [{ uid: 'me', displayName: 'Me' }], total: 1 } }
    const w = await mountAs('observer', { project: { tiers }, me: { uid: 'me', displayName: 'Me' } })
    await button(w, 'Change My Status to Active').trigger('click')
    await flushPromises()
    const groups = w.findAll('.ph-header__group')
    expect(groups[0].findAll('img, [role="img"]').map((e) => e.attributes('title'))).toEqual(['Me', 'Zo'])
    expect(groups[1].text()).toContain('No observers.')
  })

  it('an observer who clicks becomes active at once (self-serve), with step back offered', async () => {
    const w = await mountAs('observer')
    await button(w, 'Change My Status to Active').trigger('click')
    await flushPromises()
    expect(api.requestParticipation).toHaveBeenCalledTimes(1)
    expect(button(w, 'Change My Status to Active')).toBeUndefined()
    expect(button(w, 'Participation requested')).toBeUndefined()
    expect(button(w, 'Change My Status to Observing')).toBeDefined()
    expect(w.find('.ph-header__note').text()).toBe('You are now an active member of this group.')
  })

  it('an older, moderating portal still shows the request as pending', async () => {
    api.requestParticipation.mockResolvedValue({ status: 'pending', created: true })
    const w = await mountAs('observer')
    expect(api.fetchParticipation).toHaveBeenCalledWith(7)
    const btn = button(w, 'Change My Status to Active')
    expect(btn).toBeDefined()
    expect(btn.attributes('disabled')).toBeUndefined()
    await btn.trigger('click')
    await flushPromises()
    expect(api.requestParticipation).toHaveBeenCalledTimes(1)
    const pending = button(w, 'Participation requested')
    expect(pending).toBeDefined()
    expect(pending.attributes('disabled')).toBeDefined()
    expect(w.find('.ph-header__note').text()).toContain('admins and chairs')
  })

  it('a pending request survives reload (status comes from the server)', async () => {
    api.fetchParticipation.mockResolvedValue({ tier: 'observer', status: 'pending' })
    const w = await mountAs('observer')
    expect(button(w, 'Participation requested').attributes('disabled')).toBeDefined()
    expect(button(w, 'Change My Status to Active')).toBeUndefined()
  })

  it('shows the server error and keeps the button usable', async () => {
    api.requestParticipation.mockRejectedValue({ response: { data: { error: 'The portal could not be reached. Try again shortly.' } } })
    const w = await mountAs('observer')
    await button(w, 'Change My Status to Active').trigger('click')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toBe('The portal could not be reached. Try again shortly.')
    expect(button(w, 'Change My Status to Active').attributes('disabled')).toBeUndefined()
  })

  it('an active member can step back only after confirming', async () => {
    const w = await mountAs('active')
    expect(api.fetchParticipation).not.toHaveBeenCalled()
    expect(button(w, 'Change My Status to Active')).toBeUndefined()
    await button(w, 'Change My Status to Observing').trigger('click')
    expect(api.stepBackParticipation).not.toHaveBeenCalled()
    expect(w.find('#ph-stepback-q').exists()).toBe(true)
    await button(w, 'Cancel').trigger('click')
    expect(w.find('#ph-stepback-q').exists()).toBe(false)
    await button(w, 'Change My Status to Observing').trigger('click')
    await button(w, 'Change to Observing').trigger('click')
    await flushPromises()
    expect(api.stepBackParticipation).toHaveBeenCalledWith(7)
    expect(w.find('.ph-header__note').text()).toBe('You are now observing this group.')
    expect(button(w, 'Change My Status to Active')).toBeDefined()
  })

  it('admins see the participate button, but clicking it only explains and calls nothing', async () => {
    const w = await mountAs('admin')
    const labels = w.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('Change My Status to Observing')
    await button(w, 'Change My Status to Active').trigger('click')
    await flushPromises()
    expect(api.requestParticipation).not.toHaveBeenCalled()
    expect(api.fetchParticipation).not.toHaveBeenCalled()
    expect(w.find('.ph-header__note').text()).toContain('already have full access')
    expect(button(w, 'Change My Status to Active').attributes('disabled')).toBeUndefined()
  })

  it('chairs and an unknown tier see neither action', async () => {
    for (const t of ['chair', undefined]) {
      const w = await mountAs(t)
      const labels = w.findAll('button').map((b) => b.text())
      expect(labels).not.toContain('Change My Status to Active')
      expect(labels).not.toContain('Change My Status to Observing')
    }
    expect(api.fetchParticipation).not.toHaveBeenCalled()
  })
})

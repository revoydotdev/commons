import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('../options/api.js', () => ({ fetchOptions: vi.fn(), saveOption: vi.fn() }))
vi.mock('../options/sync.js', () => ({ applyNotifyLevel: vi.fn() }))
vi.mock('./PhIcon.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))

import { fetchOptions, saveOption } from '../options/api.js'
import { applyNotifyLevel } from '../options/sync.js'
import NotifyMenu from './NotifyMenu.vue'

const group = { id: 5, name: 'Podcast', notify: 'all', resources: {} }
const mountMenu = async () => {
  const w = mount(NotifyMenu, { props: { projectId: 5 }, attachTo: document.body })
  await flushPromises()
  return w
}

describe('NotifyMenu', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    fetchOptions.mockReset().mockResolvedValue({ groups: [{ ...group }] })
    saveOption.mockReset()
    applyNotifyLevel.mockReset().mockResolvedValue({ talk: 'ok', deck: 'ok' })
  })

  it('shows the current level on the button', async () => {
    const w = await mountMenu()
    expect(w.find('button').text()).toContain('Notifications')
    expect(w.find('button').text()).toContain('All activity')
    w.unmount()
  })

  it('renders nothing for a group that is not listed (archived) or when the list fails', async () => {
    fetchOptions.mockResolvedValue({ groups: [{ ...group, id: 9 }] })
    const w = await mountMenu()
    expect(w.find('button').exists()).toBe(false)
    w.unmount()
    fetchOptions.mockRejectedValue(new Error('500'))
    const w2 = await mountMenu()
    expect(w2.find('button').exists()).toBe(false)
    w2.unmount()
  })

  it('is a menu button: opens with the three levels, Escape closes and refocuses', async () => {
    const w = await mountMenu()
    const btn = w.find('.ph-notify__btn')
    expect(btn.attributes('aria-haspopup')).toBe('menu')
    expect(btn.attributes('aria-expanded')).toBe('false')
    await btn.trigger('click')
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('true')
    const items = w.findAll('[role="menuitemradio"]')
    expect(items.map((i) => i.text().replace('✓', '').trim())).toEqual(['All activity', 'Mentions & direct replies', 'Off'])
    expect(items[0].attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(items[0].element)
    await w.find('[role="menu"]').trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1].element)
    await w.find('[role="menu"]').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(w.find('[role="menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(btn.element)
    w.unmount()
  })

  it('saves immediately through the shared API and confirms', async () => {
    saveOption.mockResolvedValue({ ...group, notify: 'off' })
    const w = await mountMenu()
    await w.find('.ph-notify__btn').trigger('click')
    await w.findAll('[role="menuitemradio"]')[2].trigger('click')
    await flushPromises()
    expect(saveOption).toHaveBeenCalledWith(5, { notify: 'off' })
    expect(applyNotifyLevel).toHaveBeenCalled()
    expect(w.find('[role="status"]').text()).toBe('Saved')
    expect(w.find('.ph-notify__btn').text()).toContain('Off')
    w.unmount()
  })

  it('reverts and reports when saving fails', async () => {
    saveOption.mockRejectedValue(new Error('500'))
    const w = await mountMenu()
    await w.find('.ph-notify__btn').trigger('click')
    await w.findAll('[role="menuitemradio"]')[1].trigger('click')
    await flushPromises()
    expect(w.find('[role="status"]').text()).toContain('Could not save')
    expect(w.find('.ph-notify__btn').text()).toContain('All activity')
    w.unmount()
  })

  describe('with email settings shown', () => {
    const observer = { level: 'digest', default: 'digest', floor: 'off', source: 'default', override: null, allowed: ['off', 'mentions', 'digest', 'immediate'], tier: 'observer' }
    const active = { level: 'immediate', default: 'immediate', floor: 'digest', source: 'default', override: null, allowed: ['digest', 'immediate'], tier: 'active' }
    const settings = { global: 'on', personalNow: true, digestHour: 7, nativeMailArmed: false }
    const open = async (email, s = settings) => {
      fetchOptions.mockResolvedValue({ groups: [{ ...group, email }], email: s })
      const w = await mountMenu()
      await w.find('.ph-notify__btn').trigger('click')
      await flushPromises()
      return w
    }
    const texts = (els) => els.map((e) => e.text().replace('✓', '').trim())

    it('puts an Email group above the in-app levels and names the email level on the button', async () => {
      const w = await open(observer)
      expect(w.find('.ph-notify__btn').text()).toContain('Daily summary')
      const groups = w.findAll('[role="group"]')
      expect(groups).toHaveLength(2)
      expect(w.find('#ph-notify-email').text()).toBe('Email')
      expect(w.find('#ph-notify-app').text()).toBe('In Nextcloud')
      expect(texts(groups[0].findAll('[role="menuitemradio"]'))).toEqual(['Every update', 'Daily summary', "Only when it's about me", 'No email'])
      expect(texts(groups[1].findAll('[role="menuitemradio"]'))).toEqual(['All activity', 'Mentions & direct replies', 'Off'])
      expect(groups[0].find('[aria-checked="true"]').text()).toContain('Daily summary')
      expect(w.find('[role="separator"]').exists()).toBe(true)
      w.unmount()
    })

    it('active member: no level below the floor, a step-back link instead', async () => {
      const w = await open(active)
      const g = w.findAll('[role="group"]')[0]
      expect(texts(g.findAll('[role="menuitemradio"]'))).toEqual(['Every update', 'Daily summary'])
      const more = g.find('a[role="menuitem"]')
      expect(more.text()).toBe('Want less? Step back to observing')
      expect(more.attributes('href')).toBe('/apps/projecthub/options/notifications')
      // Arrow keys reach the link too.
      const all = w.findAll('[role="menuitemradio"], [role="menuitem"]')
      await w.find('[role="menu"]').trigger('keydown', { key: 'End' })
      expect(document.activeElement).toBe(all[all.length - 1].element)
      w.unmount()
    })

    it('saves the email level on its own, without touching Talk or Deck', async () => {
      saveOption.mockResolvedValue({ ...group, email: { ...observer, level: 'off', source: 'choice', override: 'off' } })
      const w = await open(observer)
      await w.findAll('[role="group"]')[0].findAll('[role="menuitemradio"]')[3].trigger('click')
      await flushPromises()
      expect(saveOption).toHaveBeenCalledWith(5, { email: 'off' })
      expect(applyNotifyLevel).not.toHaveBeenCalled()
      expect(w.find('[role="status"]').text()).toBe('Saved')
      expect(w.find('.ph-notify__btn').text()).toContain('No email')
      w.unmount()
    })

    it('global off: the Email group is one link to the settings', async () => {
      const w = await open(observer, { ...settings, global: 'off' })
      expect(w.find('.ph-notify__btn').text()).toContain('Email off')
      const g = w.findAll('[role="group"]')[0]
      expect(g.findAll('[role="menuitemradio"]')).toHaveLength(0)
      expect(g.find('a[role="menuitem"]').text()).toBe('All group email is off. Change it in settings')
      w.unmount()
    })

    it('no Email group for someone outside the project member list', async () => {
      const w = await open({ ...observer, tier: 'none', allowed: [] })
      expect(w.find('#ph-notify-email').exists()).toBe(false)
      expect(w.findAll('[role="menuitemradio"]')).toHaveLength(3)
      w.unmount()
    })
  })

  describe('last write wins', () => {
    const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
    const pickLevel = async (w, i) => {
      await w.find('.ph-notify__btn').trigger('click')
      await flushPromises()
      await w.findAll('[role="menuitemradio"]')[i].trigger('click')
    }

    it('a late failure of an older save does not roll back a newer successful one', async () => {
      const first = defer()
      saveOption.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...group, notify: 'mentions' })
      const w = await mountMenu()
      await pickLevel(w, 2)
      await pickLevel(w, 1)
      await flushPromises()
      first.reject(new Error('500'))
      await flushPromises()
      expect(w.find('.ph-notify__btn').text()).toContain('Mentions')
      expect(w.find('[role="status"]').text()).toBe('Saved')
      expect(applyNotifyLevel).toHaveBeenCalledTimes(1)
      w.unmount()
    })

    it('a failed newest save goes back to the last confirmed level and starts no sync for the older one', async () => {
      const first = defer()
      saveOption.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('500'))
      const w = await mountMenu()
      await pickLevel(w, 2)
      await pickLevel(w, 1)
      await flushPromises()
      first.resolve({ ...group, notify: 'off' })
      await flushPromises()
      expect(applyNotifyLevel).not.toHaveBeenCalled()
      expect(w.find('.ph-notify__btn').text()).toContain('Off')
      expect(w.find('[role="status"]').text()).toContain('Could not save')
      w.unmount()
    })

    it('email level: an older failure does not undo a newer save', async () => {
      const observer = { level: 'digest', default: 'digest', floor: 'off', source: 'default', override: null, allowed: ['off', 'mentions', 'digest', 'immediate'], tier: 'observer' }
      fetchOptions.mockResolvedValue({ groups: [{ ...group, email: observer }], email: { global: 'on', personalNow: true, digestHour: 7, nativeMailArmed: false } })
      const first = defer()
      saveOption.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...group, email: { ...observer, level: 'immediate' } })
      const w = await mountMenu()
      const pickEmail = async (i) => {
        await w.find('.ph-notify__btn').trigger('click')
        await flushPromises()
        await w.findAll('[role="group"]')[0].findAll('[role="menuitemradio"]')[i].trigger('click')
      }
      await pickEmail(3)
      await pickEmail(0)
      await flushPromises()
      first.reject(new Error('500'))
      await flushPromises()
      expect(w.find('.ph-notify__btn').text()).not.toContain('No email')
      expect(w.find('[role="status"]').text()).toBe('Saved')
      w.unmount()
    })
  })
})

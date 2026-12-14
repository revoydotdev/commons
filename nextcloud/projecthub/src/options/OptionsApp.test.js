import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const state = {}
vi.mock('@nextcloud/initial-state', () => ({
  loadState: (app, key, fallback) => (key in state ? state[key] : fallback),
}))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
vi.mock('./api.js', () => ({
  saveOption: vi.fn(),
  saveAllOptions: vi.fn(),
  saveAllEmail: vi.fn(),
  saveEmailSettings: vi.fn(),
  fetchOptions: vi.fn(),
}))
vi.mock('../api.js', () => ({ stepBackParticipation: vi.fn() }))
vi.mock('./sync.js')

import { fetchOptions, saveAllEmail, saveEmailSettings, saveOption, saveAllOptions } from './api.js'
import { stepBackParticipation } from '../api.js'
import { applyNotifyLevel } from './sync.js'
import OptionsApp from './OptionsApp.vue'

const res = { talkToken: null, deckBoardId: null, calendarUri: null }
const groups = () => [
  { id: 1, name: 'Africa Hub', category: 'hubs', notify: 'all', resources: res },
  { id: 2, name: 'Podcast WG', category: 'working-groups', notify: 'mentions', resources: res },
]

async function mountApp(section = 'notifications') {
  state.groups = groups()
  state.categories = [
    { key: 'hubs', label: 'Regional Hubs' },
    { key: 'working-groups', label: 'Working Groups' },
    { key: 'other', label: 'Other groups' },
    { key: 'admin', label: 'Admin' },
  ]
  state.section = section
  const w = mount(OptionsApp, { attachTo: document.body })
  await flushPromises()
  return w
}

describe('OptionsApp', () => {
  beforeEach(() => {
    saveOption.mockReset()
    saveAllOptions.mockReset()
    saveAllEmail.mockReset()
    saveEmailSettings.mockReset()
    fetchOptions.mockReset()
    stepBackParticipation.mockReset()
    delete state.email
    applyNotifyLevel.mockReset().mockResolvedValue({ talk: 'ok', deck: 'ok' })
    document.body.innerHTML = ''
  })

  it('renders notifications grouped by category from initial state', async () => {
    const w = await mountApp()
    expect(w.text()).toContain('Regional Hubs')
    expect(w.text()).toContain('Working Groups')
    expect(w.text()).toContain('Africa Hub')
    const rows = w.findAll('.ph-options__row')
    expect(rows[0].findAll('input[type="radio"]')).toHaveLength(3)
    expect(rows[0].find('input[value="all"]').element.checked).toBe(true)
    expect(rows[1].find('input[value="mentions"]').element.checked).toBe(true)
    expect(w.find('input[type="checkbox"]').exists()).toBe(false)
    w.unmount()
  })

  it('side nav is a plain section list with no collapse toggle', async () => {
    const w = await mountApp()
    expect(w.find('.app-navigation-toggle').exists()).toBe(false)
    expect(w.find('nav[aria-label="Notifications"]').exists()).toBe(true)
    expect(w.find('[aria-current="page"]').text()).toBe('Notifications')
    w.unmount()
  })

  it('Manage groups is its own page for admins: no tab in Notifications, no Notifications nav on it', async () => {
    state.isAdmin = true
    const opts = await mountApp()
    expect(opts.findAll('a').some((a) => a.text() === 'Manage groups')).toBe(false)
    opts.unmount()
    const w = await mountApp('manage')
    state.isAdmin = false
    expect(w.find('h1').text()).toBe('Manage groups')
    expect(w.find('nav[aria-label="Notifications"]').exists()).toBe(false)
    w.unmount()
    const denied = await mountApp('manage')
    expect(denied.find('h1').text()).toBe('Notifications')
    denied.unmount()
  })

  it('has no Visibility entry and defaults to Notifications, even for a stale visibility section', async () => {
    const w = await mountApp('visibility')
    const links = w.findAll('.ph-options__navlink').map((a) => a.text())
    expect(links).toEqual(['Notifications'])
    expect(w.text()).not.toMatch(/visibility|hidden group|Hide /i)
    expect(w.find('h1').text()).toBe('Notifications')
    expect(w.find('[aria-current="page"]').text()).toBe('Notifications')
    w.unmount()
  })

  it('reverts and shows an error when the PUT fails', async () => {
    saveOption.mockRejectedValue(new Error('500'))
    const w = await mountApp()
    await w.find('input[name="notify-1"][value="off"]').setValue(true)
    await flushPromises()
    expect(w.find('input[name="notify-1"][value="all"]').element.checked).toBe(true)
    expect(w.text()).toContain('Could not save')
    expect(applyNotifyLevel).not.toHaveBeenCalled()
    w.unmount()
  })

  it('keeps the pref and warns quietly when a sync step errors', async () => {
    saveOption.mockResolvedValue({ ...groups()[0], notify: 'off' })
    applyNotifyLevel.mockResolvedValue({ talk: 'error', deck: 'ok' })
    const w = await mountApp('notifications')
    await w.find('input[name="notify-1"][value="off"]').setValue(true)
    await flushPromises()
    expect(saveOption).toHaveBeenCalledWith(1, { notify: 'off' })
    expect(w.text()).toContain('Saved, but Talk could not be updated')
    expect(w.find('input[name="notify-1"][value="off"]').element.checked).toBe(true)
    w.unmount()
  })

  describe('Set all groups', () => {
    const apply = async (w, level) => {
      await w.find('#ph-bulk-level').setValue(level)
      await w.find('.ph-options__bulk').trigger('submit')
      await flushPromises()
    }

    it('applies one level to every group and summarises', async () => {
      saveAllOptions.mockResolvedValue({ results: [{ id: 1, ok: true }, { id: 2, ok: true }] })
      const w = await mountApp()
      await apply(w, 'mentions')
      expect(saveAllOptions).toHaveBeenCalledWith('mentions', [1, 2])
      expect(applyNotifyLevel).toHaveBeenCalledTimes(2)
      expect(w.find('input[name="notify-1"][value="mentions"]').element.checked).toBe(true)
      expect(w.find('.ph-options__bulk-report').text()).toContain('all 2 groups')
      w.unmount()
    })

    it('names the groups that failed and leaves them unchanged', async () => {
      saveAllOptions.mockResolvedValue({ results: [{ id: 1, ok: true }, { id: 2, ok: false, error: 'not_found' }] })
      const w = await mountApp()
      await apply(w, 'mentions')
      const report = w.find('.ph-options__bulk-report').text()
      expect(report).toContain('Saved 1 of 2')
      expect(report).toContain('Podcast WG')
      expect(applyNotifyLevel).toHaveBeenCalledTimes(1)
      w.unmount()
    })

    it('asks before turning everything off', async () => {
      saveAllOptions.mockResolvedValue({ results: [{ id: 1, ok: true }, { id: 2, ok: true }] })
      const w = await mountApp()
      await apply(w, 'off')
      expect(saveAllOptions).not.toHaveBeenCalled()
      expect(w.find('[role="alertdialog"]').text()).toContain('all 2 groups')
      await w.findAll('.ph-options__confirm button')[1].trigger('click')
      expect(saveAllOptions).not.toHaveBeenCalled()
      await w.find('.ph-options__bulk').trigger('submit')
      await w.findAll('.ph-options__confirm button')[0].trigger('click')
      await flushPromises()
      expect(saveAllOptions).toHaveBeenCalledWith('off', [1, 2])
      w.unmount()
    })

    it('shows an error and changes nothing when the request fails', async () => {
      saveAllOptions.mockRejectedValue(new Error('500'))
      const w = await mountApp()
      await apply(w, 'mentions')
      expect(w.text()).toContain('Nothing was changed')
      expect(w.find('input[name="notify-1"][value="all"]').element.checked).toBe(true)
      w.unmount()
    })
  })

  describe('Email', () => {
    // As EmailPreferencePolicy::describe() returns them.
    const observer = (over = {}) => ({ level: 'digest', default: 'digest', floor: 'off', source: 'default', override: null, allowed: ['off', 'mentions', 'digest', 'immediate'], tier: 'observer', ...over })
    const active = (over = {}) => ({ level: 'immediate', default: 'immediate', floor: 'digest', source: 'default', override: null, allowed: ['digest', 'immediate'], tier: 'active', ...over })
    const settings = (over = {}) => ({ global: 'on', personalNow: true, digestHour: 7, nativeMailArmed: false, ...over })

    async function mountEmail({ g1 = active(), g2 = observer(), email = settings() } = {}) {
      state.groups = [
        { ...groups()[0], email: g1 },
        { ...groups()[1], email: g2 },
      ]
      state.section = 'notifications'
      state.email = email
      const w = mount(OptionsApp, { attachTo: document.body })
      await flushPromises()
      return w
    }
    const options = (w, id) => w.findAll(`#email-${id} option`).map((o) => ({ value: o.element.value, text: o.text(), disabled: o.element.disabled }))

    it('stays hidden while email_mode hides it', async () => {
      const w = await mountApp()
      expect(w.text()).not.toContain('Email from your groups')
      expect(w.find('select[id^="email-"]').exists()).toBe(false)
      expect(w.find('legend').text()).toBe('Notifications for Africa Hub')
      w.unmount()
    })

    it('shows the global switch, the right-away toggle and the summary time', async () => {
      const w = await mountEmail()
      expect(w.find('#ph-email-title').text()).toBe('Email from your groups')
      expect(w.find('input[name="email-global"][value="on"]').element.checked).toBe(true)
      expect(w.text()).toContain('Off: stop all group email')
      const box = w.find('.ph-email__check input')
      expect(box.element.checked).toBe(true)
      expect(w.find('.ph-email__check').text()).toBe('Email me right away when someone mentions me, replies to me or assigns me something')
      expect(w.text()).toContain('Daily summary arrives around 7:00 AM Eastern, only on days with something new.')
      expect(w.text()).not.toContain('Nextcloud is also emailing you')
      w.unmount()
    })

    it('active member: only levels at or above the floor, a disabled No email line and step back', async () => {
      const w = await mountEmail()
      expect(options(w, 1)).toEqual([
        { value: 'immediate', text: 'Every update', disabled: false },
        { value: 'digest', text: 'Daily summary', disabled: false },
        { value: '', text: 'No email: step back to observing first', disabled: true },
      ])
      expect(w.find('#email-1').element.value).toBe('immediate')
      const row = w.find('[data-group="1"]')
      expect(row.text()).toContain("You're active here")
      expect(row.find('.ph-email__hint').text()).toBe('default for active members')
      expect(row.text()).not.toContain('Reset to default')
      expect(row.find('.ph-email__floor').text()).toMatch(/Want less\?\s+Step back to observing\s+in this group\./)
      expect(row.find('legend').text()).toContain('In Nextcloud:')
      w.unmount()
    })

    it('observer: every level, default hint, no step back', async () => {
      const w = await mountEmail()
      expect(options(w, 2).map((o) => o.text)).toEqual(['Every update', 'Daily summary', "Only when it's about me", 'No email'])
      const row = w.find('[data-group="2"]')
      expect(row.text()).toContain("You're observing")
      expect(row.find('.ph-email__hint').text()).toBe('default for observers')
      expect(row.find('.ph-email__floor').exists()).toBe(false)
      w.unmount()
    })

    it('saves a choice, shows it as your choice, and Reset to default deletes it', async () => {
      saveOption.mockResolvedValueOnce({ ...groups()[1], email: observer({ level: 'off', source: 'choice', override: 'off' }) })
      const w = await mountEmail()
      await w.find('#email-2').setValue('off')
      await flushPromises()
      expect(saveOption).toHaveBeenCalledWith(2, { email: 'off' })
      const row = w.find('[data-group="2"]')
      expect(row.find('.ph-email__hint').text()).toBe('your choice')
      saveOption.mockResolvedValueOnce({ ...groups()[1], email: observer() })
      const reset = row.findAll('button').find((b) => b.text() === 'Reset to default')
      await reset.trigger('click')
      await flushPromises()
      expect(saveOption).toHaveBeenLastCalledWith(2, { email: 'default' })
      expect(row.find('.ph-email__hint').text()).toBe('default for observers')
      expect(applyNotifyLevel).not.toHaveBeenCalled()
      w.unmount()
    })

    it('explains a clamped choice after promotion', async () => {
      const w = await mountEmail({ g1: active({ level: 'digest', source: 'clamped', override: 'off' }) })
      expect(w.find('#email-1').element.value).toBe('digest')
      expect(w.find('[data-group="1"] .ph-email__hint').text()).toBe('You chose No email. Active members get at least a daily summary.')
      expect(w.find('[data-group="1"]').text()).toContain('Reset to default')
      w.unmount()
    })

    it('reverts the select and reports when saving fails', async () => {
      saveOption.mockRejectedValue(new Error('500'))
      const w = await mountEmail()
      await w.find('#email-2').setValue('off')
      await flushPromises()
      expect(w.find('#email-2').element.value).toBe('digest')
      expect(w.text()).toContain('Could not save the email setting for Podcast WG')
      w.unmount()
    })

    it('global off disables every group select and refreshes the effective levels', async () => {
      saveEmailSettings.mockResolvedValue({ email: settings({ global: 'off' }) })
      fetchOptions.mockResolvedValue({ groups: [{ ...groups()[0], email: active({ level: 'off' }) }, { ...groups()[1], email: observer({ level: 'off' }) }] })
      const w = await mountEmail()
      await w.find('input[name="email-global"][value="off"]').setValue(true)
      await flushPromises()
      expect(saveEmailSettings).toHaveBeenCalledWith({ global: 'off' })
      expect(fetchOptions).toHaveBeenCalled()
      expect(w.find('#email-1').element.disabled).toBe(true)
      expect(w.find('#email-2').element.disabled).toBe(true)
      expect(w.find('#email-1').element.value).toBe('off')
      expect(w.find('.ph-email__check input').element.disabled).toBe(true)
      expect(w.text()).toContain('All group email is off.')
      expect(w.find('.ph-email__floor').exists()).toBe(false)
      w.unmount()
    })

    it('the right-away toggle saves on its own', async () => {
      saveEmailSettings.mockResolvedValue({ email: settings({ personalNow: false }) })
      const w = await mountEmail()
      await w.find('.ph-email__check input').setValue(false)
      await flushPromises()
      expect(saveEmailSettings).toHaveBeenCalledWith({ personalNow: false })
      expect(fetchOptions).not.toHaveBeenCalled()
      w.unmount()
    })

    it('native mail notice: one click hands email back to group settings', async () => {
      saveEmailSettings.mockResolvedValue({ email: settings({ nativeMailArmed: false }) })
      const w = await mountEmail({ email: settings({ nativeMailArmed: true }) })
      expect(w.text()).toContain('Nextcloud is also emailing you notifications separately.')
      await w.findAll('button').find((b) => b.text() === 'Let group settings handle email').trigger('click')
      await flushPromises()
      expect(saveEmailSettings).toHaveBeenCalledWith({ nativeMail: 'off' })
      expect(w.text()).not.toContain('Nextcloud is also emailing you')
      w.unmount()
    })

    it('Set all groups (email) asks before No email and reports groups kept at the floor', async () => {
      saveAllEmail.mockResolvedValue({
        groups: [{ ...groups()[0], email: active({ level: 'digest', source: 'clamped', override: 'off' }) }, { ...groups()[1], email: observer({ level: 'off', source: 'choice', override: 'off' }) }],
        results: [{ id: 1, ok: true, clamped: true }, { id: 2, ok: true }],
      })
      const w = await mountEmail()
      await w.find('#ph-bulk-email').setValue('off')
      await w.find('.ph-email__bulk').trigger('submit')
      expect(saveAllEmail).not.toHaveBeenCalled()
      expect(w.find('#ph-bulk-email-confirm').text()).toContain("Groups you're active in still send a daily summary")
      await w.findAll('.ph-email__bulk .ph-options__confirm button')[0].trigger('click')
      await flushPromises()
      expect(saveAllEmail).toHaveBeenCalledWith('off', [1, 2])
      const report = w.find('.ph-email__report').text()
      expect(report).toContain('email for all 2 groups is now No email')
      expect(report).toContain("You're active in Africa Hub, so those still send a daily summary.")
      expect(w.find('#email-1').element.value).toBe('digest')
      expect(w.find('#email-2').element.value).toBe('off')
      expect(saveAllOptions).not.toHaveBeenCalled()
      w.unmount()
    })

    it('step back to observing: confirm, call the participation action, refresh the row', async () => {
      stepBackParticipation.mockResolvedValue({})
      fetchOptions.mockResolvedValue({ groups: [{ ...groups()[0], email: observer() }, { ...groups()[1], email: observer() }] })
      const w = await mountEmail()
      await w.find('.ph-email__floor button').trigger('click')
      expect(w.find('[role="alertdialog"]').text()).toContain('Step back to observing in Africa Hub?')
      await w.find('[role="alertdialog"] button').trigger('click')
      await flushPromises()
      expect(stepBackParticipation).toHaveBeenCalledWith(1)
      const row = w.find('[data-group="1"]')
      expect(row.text()).toContain('You are now observing this group.')
      expect(row.text()).toContain("You're observing")
      expect(options(w, 1)).toHaveLength(4)
      w.unmount()
    })
  })

  describe('last write wins', () => {
    const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

    it('a late failure of an older save does not roll back a newer successful one', async () => {
      const first = defer()
      saveOption.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...groups()[0], notify: 'mentions' })
      const w = await mountApp()
      await w.find('input[name="notify-1"][value="off"]').setValue(true)
      await w.find('input[name="notify-1"][value="mentions"]').setValue(true)
      await flushPromises()
      first.reject(new Error('500'))
      await flushPromises()
      expect(w.find('input[name="notify-1"][value="mentions"]').element.checked).toBe(true)
      expect(w.text()).not.toContain('Could not save')
      expect(applyNotifyLevel).toHaveBeenCalledTimes(1)
      expect(applyNotifyLevel.mock.calls[0][1]).toBe('mentions')
      w.unmount()
    })

    it('a superseded success starts no sync, and a failed newest save restores the last confirmed level', async () => {
      const first = defer()
      saveOption.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('500'))
      const w = await mountApp()
      await w.find('input[name="notify-1"][value="off"]').setValue(true)
      await w.find('input[name="notify-1"][value="mentions"]').setValue(true)
      await flushPromises()
      expect(w.text()).toContain('Could not save')
      first.resolve({ ...groups()[0], notify: 'off' })
      await flushPromises()
      expect(applyNotifyLevel).not.toHaveBeenCalled()
      expect(w.find('input[name="notify-1"][value="off"]').element.checked).toBe(true)
      w.unmount()
    })

    it('person-wide settings: an older failure leaves the newer value alone', async () => {
      const first = defer()
      saveEmailSettings.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ email: { global: 'on', personalNow: true, digestHour: 7, nativeMailArmed: false } })
      fetchOptions.mockResolvedValue({ groups: groups() })
      state.groups = [{ ...groups()[0], email: { level: 'digest', default: 'digest', floor: 'off', source: 'default', override: null, allowed: ['off', 'digest'], tier: 'observer' } }]
      state.section = 'notifications'
      state.email = { global: 'on', personalNow: true, digestHour: 7, nativeMailArmed: false }
      const w = mount(OptionsApp, { attachTo: document.body })
      await flushPromises()
      await w.find('input[name="email-global"][value="off"]').setValue(true)
      await w.find('input[name="email-global"][value="on"]').setValue(true)
      await flushPromises()
      first.reject(new Error('500'))
      await flushPromises()
      expect(w.find('input[name="email-global"][value="on"]').element.checked).toBe(true)
      expect(w.text()).not.toContain('Could not save your email settings')
      w.unmount()
    })
  })
})

import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import EventDialog from './EventDialog.vue'

afterEach(() => {
  vi.useRealTimers()
})

describe('EventDialog people search', () => {
  it('does not search when unmounted during the debounce', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const searchPeople = vi.fn().mockResolvedValue([])
    const wrapper = mount(EventDialog, {
      props: { open: true, day: new Date(2026, 9, 8), canSearch: true, searchPeople },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.find('input[type="search"]').setValue('Winif')
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(1000)
    expect(searchPeople).not.toHaveBeenCalled()
  })

  it('searches after the debounce while mounted (control)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const searchPeople = vi.fn().mockResolvedValue([])
    const wrapper = mount(EventDialog, {
      props: { open: true, day: new Date(2026, 9, 8), canSearch: true, searchPeople },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.find('input[type="search"]').setValue('Winif')
    await vi.advanceTimersByTimeAsync(1000)
    expect(searchPeople).toHaveBeenCalledWith('Winif')
    wrapper.unmount()
  })
})

describe('EventDialog Escape', () => {
  it('closes on Escape typed in the title field, where focus starts', async () => {
    const wrapper = mount(EventDialog, {
      props: { open: true, day: new Date(2026, 9, 8) },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    const title = wrapper.find('form input:not([type="search"])')
    await title.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('does not close while busy saving', async () => {
    const wrapper = mount(EventDialog, {
      props: { open: true, day: new Date(2026, 9, 8), busy: true },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.find('form input:not([type="search"])').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()
  })
})

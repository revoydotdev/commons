// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { KeepAlive, defineComponent, h, onActivated, onMounted, ref } from 'vue'
import { lazyView } from './views.js'

// Host that toggles one view in and out of a KeepAlive, like Shell does between tabs.
function host(component) {
  const on = ref(true)
  const Host = defineComponent({
    setup: () => () => h(KeepAlive, null, { default: () => (on.value ? h(component, { projectId: 7 }) : h('div', { class: 'other' })) }),
  })
  return { on, wrapper: mount(Host) }
}

async function settle() {
  await flushPromises()
  await new Promise((r) => setTimeout(r, 0))
  await flushPromises()
}

describe('lazyView', () => {
  it('loads the chunk once and keeps the instance alive; onActivated reaches the inner view', async () => {
    const counts = { mounted: 0, activated: 0 }
    const Inner = defineComponent({
      props: { projectId: Number },
      setup() {
        onMounted(() => { counts.mounted++ })
        onActivated(() => { counts.activated++ })
        return () => h('div', { class: 'inner' }, 'inner view')
      },
    })
    const loader = vi.fn(() => Promise.resolve({ __esModule: true, default: Inner }))
    const { on, wrapper } = host(lazyView(loader))
    await settle()
    expect(wrapper.find('.inner').exists()).toBe(true)
    expect(counts).toEqual({ mounted: 1, activated: 1 })

    on.value = false
    await settle()
    on.value = true
    await settle()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(counts).toEqual({ mounted: 1, activated: 2 })
  })

  it('retries a failed chunk once, then offers a reload', async () => {
    const loader = vi.fn(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
    const { wrapper } = host(lazyView(loader))
    await settle()
    expect(loader).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').text()).toContain('could not be loaded')
    expect(wrapper.find('button').text()).toBe('Reload the page')
  })

  it('a retry that succeeds renders the view', async () => {
    const Inner = defineComponent({ render: () => h('div', { class: 'inner' }) })
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ __esModule: true, default: Inner })
    const { wrapper } = host(lazyView(loader))
    await settle()
    expect(wrapper.find('.inner').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})

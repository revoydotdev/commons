import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import HillChart from './HillChart.vue'

const data = {
  available: true,
  counts: { uphill: 2, crest: 0, downhill: 1, done: 4 },
  phases: {
    uphill: [{ id: 1, title: 'A', rank: 0, url: '/c/1' }, { id: 2, title: 'B', rank: 1, url: '/c/2' }],
    crest: [],
    downhill: [{ id: 3, title: 'C', rank: 0, url: '/c/3' }],
    done: { count: 4 },
  },
}

describe('HillChart', () => {
  it('draws one linked dot per card with a text alternative', () => {
    const w = mount(HillChart, { props: { data } })
    expect(w.findAll('a.ph-hill__dot-link')).toHaveLength(3)
    expect(w.find('svg').attributes('role')).toBe('img')
    expect(w.find('desc').text()).toBe('2 uphill, 0 at the crest, 1 downhill, 4 done')
    expect(w.find('[data-test="hill-done"]').text()).toContain('4')
    expect(w.findAll('.ph-hill__card-link').map((a) => a.attributes('href'))).toEqual(['/c/1', '/c/2', '/c/3'])
  })

  it('offers Discuss in chat only when chat is available and asks before posting', async () => {
    expect(mount(HillChart, { props: { data } }).text()).not.toContain('Discuss in chat')
    const w = mount(HillChart, { props: { data, canChat: true } })
    await w.find('button').trigger('click')
    expect(w.text()).toContain('Post a link in Project Chat?')
    expect(w.emitted('discuss')).toBeUndefined()
    await w.find('.ph-hill__btn--primary').trigger('click')
    expect(w.emitted('discuss')[0][0].id).toBe(1)
  })
})

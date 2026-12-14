import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const h = vi.hoisted(() => ({
  state: {},
  postCard: null,
  get: null,
  post: null,
}))

vi.mock('@nextcloud/initial-state', () => ({
  loadState: (app, key) => h.state[key],
}))

vi.mock('@nextcloud/axios', () => ({
  default: {
    get: (...args) => h.get(...args),
    post: (...args) => h.post(...args),
  },
}))

vi.mock('@nextcloud/router', () => ({
  generateUrl: (p) => p,
  generateOcsUrl: (p, params = {}) => '/ocs/v2.php/' + p.replace('{token}', params.token),
}))

import App from './App.vue'
import HillChart from './components/hill/HillChart.vue'

const project = {
  id: 7,
  name: 'Enormicom HQ',
  emoji: '🏢',
  description: 'Where everybody knows your name.',
  pinned: false,
  members: [
    { uid: 'ana', displayName: 'Alice Example' },
    { uid: 'bo', displayName: 'Bob Example' },
  ],
  memberTotal: 5,
  tiers: { active: { members: [{ uid: 'ana', displayName: 'Alice Example' }, { uid: 'bo', displayName: 'Bob Example' }], total: 5 }, observers: null },
  links: {
    wiki: '/cloud/apps/collectives/Enormicom-7',
    talk: '/cloud/apps/spreed/t/abc',
    tasks: '/cloud/apps/deck/#/b/3',
    calendar: '/cloud/apps/calendar/',
    docs: '/cloud/apps/files/?dir=/Enormicom',
  },
  landingUrl: '/cloud/apps/collectives/',
  wikiHomeUrl: '/cloud/apps/collectives/Enormicom-7?ph=wiki',
}

const user = { uid: 'ana', displayName: 'Alice Example' }

const RESPONSES = {
  docs: { recent: [{ title: 'Onboarding', emoji: '👋', url: '/p/onboarding', ts: 1790000000 }, { title: 'Style guide', emoji: '', url: '/p/style', ts: 1790000100 }] },
  todos: {
    open: 4,
    overdue: 2,
    next: [{ id: 1, title: 'Write the spec', due: null, url: '#' }],
  },
  schedule: { events: [{ title: 'All hands', start: 1790000000, end: 1790003600, allDay: false, url: '#' }] },
  chat: { unread: 3, lastAt: 1790000000, lastActor: 'Cy Park', lastSnippet: 'See you at the standup' },
  files: { recent: [{ name: 'budget.xlsx', url: '/f/1', ts: 1790000000, mime: 'application/vnd.ms-excel' }] },
  activity: { activities: [{ ts: 1790000000, actor: 'bo', displayName: 'Bob Example', kind: 'file', summary: 'edited the plan' }] },
  assignments: { cards: [{ id: 9, title: 'Review budget', due: null, stack: 'Doing', url: '#' }] },
}

function setup({ links = {} } = {}) {
  h.state = {
    project: { ...project, links: { ...project.links, ...links } },
    user,
  }
  return mount(App, { attachTo: document.body })
}

// The home loads its widgets in one batch request (api/p/{id}/widgets?w=a,b,...).
function batchReply(config, overrides = {}) {
  const names = config.params.w.split(',')
  return { widgets: Object.fromEntries(names.map((n) => [n, overrides[n] ?? { ok: true, data: RESPONSES[n] }])) }
}

beforeEach(() => {
  h.get = vi.fn((url, config) => Promise.resolve({ data: batchReply(config) }))
  h.post = vi.fn(() => Promise.resolve({ data: {} }))
})

vi.mock('./lib/crosslinks.js', async (orig) => ({
  ...(await orig()),
  postCardToChat: (...args) => h.postCard(...args),
}))

describe('App', () => {
  it('Discuss in chat posts once while a post is in flight, and again after a failure', async () => {
    let fail
    h.postCard = vi.fn()
      .mockReturnValueOnce(new Promise((_, rej) => { fail = rej }))
      .mockReturnValue(new Promise(() => {}))
    h.get = vi.fn((url, config) => Promise.resolve({
      data: batchReply(config, { hill: { ok: true, data: { available: true, board: { id: 3 } } } }),
    }))
    h.state = { project: { ...project }, user }
    const wrapper = mount(App, { attachTo: document.body, global: { stubs: { HillChart: true } } })
    await flushPromises()
    const hill = wrapper.findComponent(HillChart)
    hill.vm.$emit('discuss', { url: '/c/1' })
    hill.vm.$emit('discuss', { url: '/c/1' })
    expect(h.postCard).toHaveBeenCalledTimes(1)
    fail(new Error('x'))
    await flushPromises()
    expect(wrapper.find('.ph-hill-error').text()).toBe('Could not post to the chat.')
    hill.vm.$emit('discuss', { url: '/c/1' })
    expect(h.postCard).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('copies the absolute Talk room link for sharing with guests', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const wrapper = setup({ links: { talk: '/cloud/call/abc' } })
    await wrapper.find('.ph-copy-talk').trigger('click')
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/cloud/call/abc`)
    expect(wrapper.find('[role="status"]').text()).toBe('Link copied')
    wrapper.unmount()
  })

  it('offers Create poll only once the project room token is known', async () => {
    const noRoom = setup({ links: { talk: '/cloud/call/abc' } })
    await flushPromises()
    expect(noRoom.find('.ph-create-poll').exists()).toBe(false)
    noRoom.unmount()

    RESPONSES.chat = { ...RESPONSES.chat, token: 'abc' }
    try {
      const wrapper = setup({ links: { talk: '/cloud/call/abc' } })
      await flushPromises()
      await wrapper.find('.ph-create-poll').trigger('click')
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Create Poll')
      wrapper.unmount()
    } finally {
      delete RESPONSES.chat.token
    }
  })

  it('renders the header from initial state synchronously', () => {
    const wrapper = setup()
    expect(wrapper.find('h1').text()).toContain('Enormicom HQ')
    expect(wrapper.text()).toContain('Where everybody knows your name.')
    expect(wrapper.find('.ph-avatars__more').text()).toBe('+3')
    wrapper.unmount()
  })

  it('shows one Files card, without a wiki page, linking to the Files tab', () => {
    const wrapper = setup({ links: { wiki: null } })
    expect(wrapper.text()).not.toContain('Docs & Files')
    const cards = wrapper.findAll('.ph-tools > li').filter((li) => li.find('h3, h2').exists() && li.find('h3, h2').text() === 'Files - Folders')
    expect(cards).toHaveLength(1)
    expect(cards[0].find('a').attributes('href')).toMatch(/\/p\/\d+\/files$/)
    expect(wrapper.text()).toContain('To-Dos')
    wrapper.unmount()
  })

  it('puts the Message Board card first', () => {
    const wrapper = setup()
    expect(wrapper.find('.ph-tools > li h3').text()).toBe('Message Board')
    wrapper.unmount()
  })

  it('puts the Create New File card on the front page, one row per file type', () => {
    const wrapper = setup()
    const card = wrapper.findAll('.ph-tools > li').find((li) => li.find('.ph-create').exists())
    expect(card.find('h3').text()).toBe('Create New File')
    expect(card.findAll('button.ph-create__tile').map((b) => b.text())).toEqual(['Document', 'Spreadsheet', 'Presentation', 'Drawing', 'Markdown', 'Text file'])
    wrapper.unmount()
  })

  it('shows widget data once the requests resolve', async () => {
    const wrapper = setup()
    await flushPromises()
    expect(wrapper.text()).toContain('4 open')
    expect(wrapper.text()).toContain('Write the spec')
    expect(wrapper.text()).toContain('See you at the standup')
    expect(wrapper.text()).toContain('budget.xlsx')
    expect(wrapper.find('.ph-tool__badge').text()).toContain('3')
    expect(wrapper.text()).toContain('edited the plan')
    expect(wrapper.text()).toContain('Review budget')
    wrapper.unmount()
  })

  it('keeps other widgets working when one returns 500', async () => {
    h.get = vi.fn((url, config) => Promise.resolve({
      data: batchReply(config, { docs: { ok: false, error: 'server_error' } }),
    }))
    const wrapper = setup()
    await flushPromises()
    expect(wrapper.text()).toContain("Couldn't load this right now.")
    expect(wrapper.text()).toContain('4 open')
    expect(wrapper.text()).toContain('See you at the standup')
    wrapper.unmount()
  })

  it('has no pin button on the group page (pinning is on the home cards only)', () => {
    const wrapper = setup()
    expect(wrapper.find('button.ph-pin').exists()).toBe(false)
    wrapper.unmount()
  })
})

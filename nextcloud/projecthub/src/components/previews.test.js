import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ToolCard from './ToolCard.vue'
import TodosPreview from './previews/TodosPreview.vue'
import SchedulePreview from './previews/SchedulePreview.vue'
import ChatPreview from './previews/ChatPreview.vue'

// Fixed local "now": 20 Oct 2026, 12:00 local time.
const NOW = new Date(2026, 9, 20, 12, 0, 0).getTime()
const NOW_S = Math.floor(NOW / 1000)
const LOCALE = 'en-US'
const at = (day, h, m = 0) => Math.floor(new Date(2026, 9, day, h, m).getTime() / 1000)
const iso = (day, h) => new Date(2026, 9, day, h).toISOString()

function mountPreview(Comp, props) {
  return mount(Comp, { props: { locale: LOCALE, now: NOW, href: '/tool', ...props } })
}

describe('ToolCard', () => {
  it('renders an optional subtitle under the title', () => {
    const w = mount(ToolCard, { props: { title: 'Talk', subtitle: 'Video conferencing and chat', href: '/talk', icon: 'chat' } })
    expect(w.find('.ph-tool__title').text()).toBe('Talk')
    expect(w.find('.ph-tool__subtitle').text()).toBe('Video conferencing and chat')
    const bare = mount(ToolCard, { props: { title: 'Files - Folders', icon: 'files' } })
    expect(bare.find('.ph-tool__subtitle').exists()).toBe(false)
  })

  it('makes the header a link to the tool and renders the body slot outside it', () => {
    const w = mount(ToolCard, {
      props: { title: 'Docs', href: '/docs', icon: 'docs', badge: 2 },
      slots: { default: '<p class="body-probe">Preview body</p>' },
    })
    const head = w.find('a.ph-tool__head')
    expect(head.attributes('href')).toBe('/docs')
    expect(head.find('h3').text()).toBe('Docs')
    expect(head.find('.ph-tool__badge').text()).toBe('2')
    expect(w.find('.body-probe').text()).toBe('Preview body')
    expect(w.find('a .body-probe').exists()).toBe(false)
  })

  it('hides the badge when there is none', () => {
    const w = mount(ToolCard, { props: { title: 'Chat', href: '/chat', icon: 'chat', badge: null } })
    expect(w.find('.ph-tool__badge').exists()).toBe(false)
  })
})

describe('TodosPreview', () => {
  it('renders the summary, overdue chip and due chip tones', () => {
    const w = mountPreview(TodosPreview, {
      status: 'ready',
      data: {
        open: 4,
        overdue: 1,
        next: [
          { id: 1, title: 'Ship it', due: iso(20, 18), url: '/t/1' },
          { id: 2, title: 'Late one', due: iso(18, 9), url: '/t/2' },
          { id: 3, title: 'Someday', due: null, url: '/t/3' },
        ],
      },
    })
    expect(w.find('.ph-todos__summary').text()).toContain('4 open')
    expect(w.find('.ph-chip--error').text()).toBe('1 overdue')
    const links = w.findAll('a.ph-row__link')
    expect(links.map((a) => a.attributes('href'))).toEqual(['/t/1', '/t/2', '/t/3'])
    const chips = w.findAll('.ph-row .ph-chip')
    expect(chips).toHaveLength(2)
    expect(chips[0].text()).toBe('Today')
    expect(chips[0].classes()).toContain('ph-chip--today')
    expect(chips[1].text()).toMatch(/^Overdue/)
    expect(chips[1].classes()).toContain('ph-chip--overdue')
  })

  it('omits the overdue chip when nothing is overdue', () => {
    const w = mountPreview(TodosPreview, { status: 'ready', data: { open: 2, overdue: 0, next: [] } })
    expect(w.find('.ph-todos__summary').text()).toContain('2 open')
    expect(w.find('.ph-chip--error').exists()).toBe(false)
  })

  it('tolerates a row with only a title', () => {
    const w = mountPreview(TodosPreview, { status: 'ready', data: { open: 1, next: [{ title: 'Bare' }] } })
    expect(w.text()).toContain('Bare')
    expect(w.find('.ph-row .ph-chip').exists()).toBe(false)
  })

  it('shows the empty state when nothing is open', () => {
    const w = mountPreview(TodosPreview, { status: 'ready', data: { open: 0, overdue: 0, next: [] } })
    expect(w.text()).toContain('Nothing to do. Enjoy it.')
    expect(w.find('a.ph-preview__cta').exists()).toBe(false)
    expect(w.find('.ph-preview__empty-icon').exists()).toBe(false)
  })

  it('shows the error and loading states', () => {
    expect(mountPreview(TodosPreview, { status: 'error', data: null }).text()).toContain("Couldn't load this right now.")
    expect(mountPreview(TodosPreview, { status: 'loading', data: null }).text()).toContain('Loading')
  })
})

describe('SchedulePreview', () => {
  it('renders a date block, title link and time range per event', () => {
    const w = mountPreview(SchedulePreview, {
      status: 'ready',
      data: {
        events: [
          { title: 'Standup', start: at(20, 10), end: at(20, 11), allDay: false, url: '/c/1' },
          { title: 'Offsite', start: at(20, 0), end: at(20, 23), allDay: true, url: '/c/2' },
        ],
      },
    })
    const months = w.findAll('.ph-date__month').map((e) => e.text())
    const days = w.findAll('.ph-date__day').map((e) => e.text())
    expect(months).toEqual(['OCT', 'OCT'])
    expect(days).toEqual(['20', '20'])
    expect(w.findAll('a.ph-row__link').map((a) => a.attributes('href'))).toEqual(['/c/1', '/c/2'])
    expect(w.text()).toContain('10:00 AM – 11:00 AM')
    expect(w.text()).toContain('All day')
  })

  it('shows the empty state with a calendar CTA', () => {
    const w = mountPreview(SchedulePreview, { status: 'ready', data: { events: [] } })
    expect(w.text()).toContain('Nothing on the schedule')
    expect(w.find('a.ph-preview__cta').exists()).toBe(false)
  })

  it('shows the error state', () => {
    expect(mountPreview(SchedulePreview, { status: 'error', data: null }).text()).toContain("Couldn't load this right now.")
  })
})

describe('ChatPreview', () => {
  it('shows the unread badge, actor and snippet with relative time', () => {
    const w = mountPreview(ChatPreview, {
      status: 'ready',
      data: { unread: 3, lastAt: NOW_S - 120, lastActor: 'Ana', lastSnippet: 'See you soon' },
    })
    const badge = w.find('.ph-chat__badge')
    expect(badge.text()).toBe('3')
    expect(badge.attributes('aria-label')).toBe('3 unread messages')
    expect(w.find('.ph-chat__line').text()).toBe('Ana: See you soon')
    expect(w.text()).toContain('2 minutes ago')
  })

  it('treats a boolean unread from an older backend as one', () => {
    const w = mountPreview(ChatPreview, { status: 'ready', data: { unread: true, lastAt: NOW_S - 60 } })
    expect(w.find('.ph-chat__badge').attributes('aria-label')).toBe('1 unread message')
    expect(w.find('.ph-chat__line').text()).toBe('1 unread message')
  })

  it('reports being caught up when there is no unread and no snippet', () => {
    const w = mountPreview(ChatPreview, { status: 'ready', data: { unread: false, lastAt: NOW_S - 60 } })
    expect(w.find('.ph-chat__badge').exists()).toBe(false)
    expect(w.text()).toContain('You are all caught up')
  })

  it('shows the empty state with a CTA', () => {
    const w = mountPreview(ChatPreview, { status: 'ready', data: { unread: 0, lastAt: null, lastSnippet: '' } })
    expect(w.text()).toContain('No messages yet')
    expect(w.find('a.ph-preview__cta').exists()).toBe(false)
  })

  it('shows the error state', () => {
    expect(mountPreview(ChatPreview, { status: 'error', data: null }).text()).toContain("Couldn't load this right now.")
  })
})

describe('no nested anchors', () => {
  it('never renders a link inside a link', () => {
    const w = mountPreview(SchedulePreview, {
      status: 'ready',
      data: { events: [{ title: 'A', start: at(20, 10), end: at(20, 11), allDay: false, url: '/a' }] },
    })
    expect(w.find('a a').exists()).toBe(false)
  })
})

describe('unlinked chat and error vs empty states', () => {
  it('shows "No chat room linked" with no links when the talk href is empty', () => {
    const w = mountPreview(ChatPreview, { href: '', data: { unread: 0, lastAt: null } })
    expect(w.text()).toContain('No chat room linked')
    expect(w.find('a').exists()).toBe(false)
  })

  it('renders the ToolCard head as a non-link when there is no href', () => {
    const w = mount(ToolCard, { props: { title: 'Chat', href: '', icon: 'chat' } })
    expect(w.find('a').exists()).toBe(false)
    expect(w.find('.ph-tool__head').exists()).toBe(true)
  })

  it.each([
    ['Schedule', SchedulePreview, 'Nothing on the schedule'],
  ])('%s shows the error state for a null payload, not the empty message', (_n, Comp, emptyText) => {
    const w = mountPreview(Comp, { status: 'ready', data: null })
    expect(w.text()).toContain("Couldn't load")
    expect(w.text()).not.toContain(emptyText)
  })

  it('still shows the empty message for a valid empty payload', () => {
    expect(mountPreview(SchedulePreview, { data: { events: [] } }).text()).toContain('Nothing on the schedule')
  })
})

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'

// Mirror App.test.js: generateUrl builds a path from the template params.
vi.mock('@nextcloud/router', () => ({
  generateUrl: (p, params = {}) =>
    p.replace('{userId}', params.userId ?? '').replace('{size}', String(params.size ?? '')),
}))

import AvatarStack from './AvatarStack.vue'
import ProjectHeader from './ProjectHeader.vue'
import ActivityFeed from './ActivityFeed.vue'

const member = (n) => ({ uid: `u${n}`, displayName: `Member ${n}` })

describe('AvatarStack', () => {
  it('shows at most 7 avatars, +N chip = total minus shown, ring class and alt text', () => {
    const members = Array.from({ length: 9 }, (_, i) => member(i + 1))
    const w = mount(AvatarStack, { props: { members, total: 12 } })
    const imgs = w.findAll('img')
    expect(imgs).toHaveLength(7)
    expect(imgs[0].attributes('alt')).toBe('Member 1')
    expect(imgs[0].attributes('title')).toBe('Member 1')
    expect(imgs[0].classes()).toContain('ph-avatars__ring')
    expect(imgs[0].attributes('src')).toBe('/avatar/u1/80')
    expect(w.find('.ph-avatars__more').text()).toBe('+5')
    expect(w.find('.ph-avatars__more').classes()).toContain('ph-avatars__ring')
    expect(w.attributes('aria-label')).toBe('12 members')
  })

  it('uses a fixed square size and an overlap of at most 25% of the diameter', () => {
    const w = mount(AvatarStack, { props: { members: [member(1), member(2), member(3)], total: 3 } })
    const imgs = w.findAll('img')
    const px = (v) => parseFloat(v)
    const size = px(imgs[0].element.style.width)
    expect(size).toBeGreaterThanOrEqual(36)
    for (const img of imgs) {
      expect(img.element.style.width).toBe(img.element.style.height)
      expect(img.attributes('width')).toBe(String(size))
    }
    expect(px(imgs[0].element.style.marginInlineStart || '0')).toBe(0)
    const overlap = Math.abs(px(imgs[1].element.style.marginInlineStart))
    expect(overlap).toBeGreaterThan(0)
    expect(overlap / size).toBeLessThanOrEqual(0.25)
    expect(imgs[0].classes()).toContain('ph-avatars__ring')
  })

  it('falls back to sized initials when the image fails to load', async () => {
    const w = mount(AvatarStack, { props: { members: [{ uid: 'a', displayName: 'Ada Lovelace' }], total: 1 } })
    await w.find('img').trigger('error')
    const chip = w.find('.ph-avatars__initials')
    expect(chip.text()).toBe('AL')
    expect(chip.element.style.width).toBe(chip.element.style.height)
    expect(parseFloat(chip.element.style.fontSize)).toBeLessThan(parseFloat(chip.element.style.width) / 2)
  })

  it('omits the chip when everyone is shown', () => {
    const w = mount(AvatarStack, { props: { members: [member(1), member(2)], total: 2 } })
    expect(w.findAll('img')).toHaveLength(2)
    expect(w.find('.ph-avatars__more').exists()).toBe(false)
  })
})

describe('ProjectHeader', () => {
  const project = { id: 42, name: 'Podcast', emoji: '🎙', description: 'Weekly', members: [], memberTotal: 0 }

  beforeEach(() => {
    sessionStorage.clear()
  })

  it('has no back link and no pin of its own (pinning is on the home cards only)', () => {
    const w = mount(ProjectHeader, { props: { project } })
    expect(w.find('.ph-back').exists()).toBe(false)
    expect(w.find('.ph-pin').exists()).toBe(false)
  })

  it('renders the title with the emoji inline and no wiki link', () => {
    const w = mount(ProjectHeader, { props: { project } })
    expect(w.find('h1').text()).toContain('Podcast')
    expect(w.text()).not.toContain('Open wiki home')
  })
})

describe('ActivityFeed', () => {
  let nowSec
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 9, 20, 15))
    nowSec = Math.floor(Date.now() / 1000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const item = (i, ts) => ({ ts, actor: `user${i}`, displayName: `User ${i}`, kind: 'file', summary: `did thing ${i}` })

  it('renders day headings for today and yesterday', () => {
    const yesterday = new Date(2026, 9, 19, 12).getTime() / 1000
    const items = [item(1, nowSec - 60), item(2, yesterday)]
    const w = mount(ActivityFeed, { props: { status: 'ready', items } })
    const heads = w.findAll('.ph-day__label').map((h) => h.text())
    expect(heads).toEqual(['Today', 'Yesterday'])
  })

  it('shows the first 8 by default and Show more reveals the rest', async () => {
    const items = Array.from({ length: 11 }, (_, i) => item(i, nowSec - 60 * (i + 1)))
    const w = mount(ActivityFeed, { props: { status: 'ready', items } })
    expect(w.findAll('.ph-feed__item')).toHaveLength(8)
    const btn = w.find('.ph-feed__toggle')
    expect(btn.attributes('type')).toBe('button')
    expect(btn.attributes('aria-expanded')).toBe('false')
    expect(btn.text()).toBe('Show more (3)')

    await btn.trigger('click')
    expect(w.findAll('.ph-feed__item')).toHaveLength(11)
    expect(w.find('.ph-feed__toggle').text()).toBe('Show less')
    expect(w.find('.ph-feed__toggle').attributes('aria-expanded')).toBe('true')
  })

  it('honours a custom initial count', () => {
    const items = Array.from({ length: 4 }, (_, i) => item(i, nowSec - 60 * (i + 1)))
    const w = mount(ActivityFeed, { props: { status: 'ready', items, initial: 2 } })
    expect(w.findAll('.ph-feed__item')).toHaveLength(2)
  })

  it('shows the designed empty state', () => {
    const w = mount(ActivityFeed, { props: { status: 'ready', items: [] } })
    expect(w.text()).toContain('No activity yet')
    expect(w.find('.ph-icon').attributes('aria-hidden')).toBe('true')
    expect(w.find('.ph-feed').exists()).toBe(false)
  })

  it('shows the error text', () => {
    const w = mount(ActivityFeed, { props: { status: 'error', items: [] } })
    expect(w.text()).toContain("Couldn't load activity.")
  })
})

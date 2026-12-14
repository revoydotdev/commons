import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import axios from '@nextcloud/axios'
import { listEvents, saveEvent, deleteEvent } from './caldav.js'
import ScheduleView from './ScheduleView.vue'
import { MONTH_DEBOUNCE_MS, RANGE_CACHE_TTL_MS } from './rangeCache.js'
// ScheduleView imports its dialogs lazily (own chunk). Loading them here first means the
// dynamic import() resolves from the module cache within the tests' flushPromises().
import './EventDialog.vue'
import './EventAdded.vue'

vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (path) => path }))
vi.mock('./caldav.js', async (orig) => ({
  calendarEditUrl: (await orig()).calendarEditUrl,
  listEvents: vi.fn(),
  saveEvent: vi.fn(),
  deleteEvent: vi.fn(),
}))

const HREF = '/remote.php/dav/calendars/bob/x/'

function calendarResponse(overrides = {}) {
  return { data: { href: HREF, writable: true, name: 'Project', ...overrides } }
}

function ev(overrides = {}) {
  return {
    href: null,
    etag: null,
    uid: 'uid-1',
    title: 'Event',
    description: '',
    location: '',
    start: new Date(2026, 9, 7, 9, 0),
    end: new Date(2026, 9, 7, 10, 0),
    allDay: false,
    recurring: false,
    rrule: null,
    raw: null,
    ...overrides,
  }
}

// Real timers (the dialog needs them): wait out the month debounce.
const settleMonth = () => new Promise((r) => setTimeout(r, MONTH_DEBOUNCE_MS + 30))
const advanceMonth = () => vi.advanceTimersByTimeAsync(MONTH_DEBOUNCE_MS + 1)

function findButton(wrapper, text) {
  return wrapper.findAll('button').find((b) => b.text() === text)
}

async function mountView({ calendar = calendarResponse(), events = [], projectId = 7 } = {}) {
  axios.get.mockResolvedValue(calendar)
  listEvents.mockResolvedValue(events)
  const wrapper = mount(ScheduleView, { props: { projectId }, global: { stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  // Only Date is faked so promises still resolve normally.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 22, 12, 0))
  saveEvent.mockImplementation(async (_href, event) => event)
  deleteEvent.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ScheduleView rendering', () => {
  it('requests the project calendar from the server endpoint for the given project', async () => {
    await mountView({ projectId: 42 })
    expect(axios.get).toHaveBeenCalledWith('/apps/projecthub/p/42/data/calendar')
  })

  it('places events in the correct day cells, including multi-day spans', async () => {
    const standup = ev({ title: 'Standup', start: new Date(2026, 9, 7, 9, 0), end: new Date(2026, 9, 7, 9, 30) })
    // All-day DTEND is exclusive: Oct 9 to Oct 12 covers 9, 10 and 11.
    const retreat = ev({
      title: 'Retreat',
      allDay: true,
      start: new Date(2026, 9, 9),
      end: new Date(2026, 9, 12),
    })
    const wrapper = await mountView({ events: [standup, retreat] })

    const cell = (key) => wrapper.find(`[data-date="${key}"]`)
    expect(cell('2026-10-07').text()).toContain('Standup')
    expect(cell('2026-10-07').text()).not.toContain('Retreat')
    expect(cell('2026-10-09').text()).toContain('Retreat')
    expect(cell('2026-10-10').text()).toContain('Retreat')
    expect(cell('2026-10-11').text()).toContain('Retreat')
    expect(cell('2026-10-12').text()).not.toContain('Retreat')
    expect(cell('2026-10-08').text()).not.toContain('Retreat')
  })

  it('shows at most three chips per day and a "+N more" control', async () => {
    const events = [1, 2, 3, 4, 5].map((i) => ev({
      title: `Item ${i}`,
      start: new Date(2026, 9, 14, 8 + i, 0),
      end: new Date(2026, 9, 14, 9 + i, 0),
    }))
    const wrapper = await mountView({ events })
    const cell = wrapper.find('[data-date="2026-10-14"]')
    expect(cell.findAll('.ph-sched-chip')).toHaveLength(3)
    expect(cell.find('.ph-sched-cell__more').text()).toBe('+2 more')
  })

  it('marks recurring events as repeating', async () => {
    const wrapper = await mountView({
      events: [ev({ title: 'Weekly', recurring: true, start: new Date(2026, 9, 5, 10, 0), end: new Date(2026, 9, 5, 11, 0) })],
    })
    const chip = wrapper.find('[data-date="2026-10-05"] .ph-sched-chip')
    expect(chip.attributes('aria-label')).toContain('repeats')
    expect(chip.find('svg').exists()).toBe(true)
  })

  it('shows the empty state and never fetches events when the project has no calendar', async () => {
    const wrapper = await mountView({ calendar: calendarResponse({ href: null, writable: false }) })
    expect(wrapper.text()).toContain('This project has no calendar yet.')
    expect(listEvents).not.toHaveBeenCalled()
  })

  it('shows an error with a Retry button when the calendar cannot be loaded', async () => {
    axios.get.mockRejectedValueOnce(new Error('boom'))
    const wrapper = mount(ScheduleView, { props: { projectId: 7 }, global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toContain('Could not load the project calendar.')
    axios.get.mockResolvedValueOnce(calendarResponse())
    await findButton(wrapper, 'Retry').trigger('click')
    await flushPromises()
    expect(listEvents).toHaveBeenCalled()
  })
})

describe('month navigation', () => {
  it('fetches the visible grid range for the initial month', async () => {
    await mountView()
    // October 2026 grid: Mon 28 Sep through Sun 1 Nov, end exclusive.
    expect(listEvents).toHaveBeenLastCalledWith(HREF, new Date(2026, 8, 28), new Date(2026, 10, 2), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('refetches with the right range when moving to the next month', async () => {
    const wrapper = await mountView()
    listEvents.mockClear()
    await wrapper.find('[aria-label="Next month"]').trigger('click')
    await settleMonth()
    // November 2026 grid: Mon 26 Oct through Sun 6 Dec.
    expect(listEvents).toHaveBeenCalledTimes(1)
    expect(listEvents).toHaveBeenCalledWith(HREF, new Date(2026, 9, 26), new Date(2026, 11, 7), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(wrapper.find('.ph-sched__title').text()).toContain('2026')
  })

  it('refetches when moving to the previous month', async () => {
    const wrapper = await mountView()
    listEvents.mockClear()
    await wrapper.find('[aria-label="Previous month"]').trigger('click')
    await settleMonth()
    // September 2026 grid: Mon 31 Aug through Sun 4 Oct.
    expect(listEvents).toHaveBeenLastCalledWith(HREF, new Date(2026, 7, 31), new Date(2026, 9, 5), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('switches to the agenda and lists only the month\'s events', async () => {
    const wrapper = await mountView({
      events: [
        ev({ title: 'In month', start: new Date(2026, 9, 3, 10, 0), end: new Date(2026, 9, 3, 11, 0) }),
        ev({ title: 'Other month', start: new Date(2026, 8, 30, 10, 0), end: new Date(2026, 8, 30, 11, 0) }),
      ],
    })
    await wrapper.find('.ph-sched__view select').setValue('agenda')
    expect(wrapper.find('.ph-sched-agenda').text()).toContain('In month')
    expect(wrapper.find('.ph-sched-agenda').text()).not.toContain('Other month')
  })

  it('view is a labelled dropdown: as calendar / as list', async () => {
    const wrapper = await mountView({ events: [] })
    expect(wrapper.find('.ph-sched__view').text()).toContain('View')
    expect(wrapper.findAll('.ph-sched__view option').map((o) => o.text())).toEqual(['as calendar', 'as list'])
    expect(wrapper.find('.ph-sched__view select').element.value).toBe('month')
  })

  it('shows the agenda empty state when the month has no events', async () => {
    const wrapper = await mountView({ events: [] })
    await wrapper.find('.ph-sched__view select').setValue('agenda')
    expect(wrapper.text()).toContain('No events this month')
  })
})

describe('read-only mode', () => {
  it('hides create controls and opens events read-only', async () => {
    const wrapper = await mountView({
      calendar: calendarResponse({ writable: false }),
      events: [ev({ title: 'Locked', href: '/x.ics', etag: '"e"', start: new Date(2026, 9, 6, 9, 0), end: new Date(2026, 9, 6, 10, 0) })],
    })
    expect(findButton(wrapper, 'Add event')).toBeUndefined()
    expect(wrapper.find('[data-date="2026-10-06"] .ph-sched-cell__date').element.tagName).toBe('SPAN')

    await wrapper.find('[data-date="2026-10-06"] .ph-sched-chip').trigger('click')
    await flushPromises() // the dialog is an async component
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(findButton(wrapper, 'Save')).toBeUndefined()
    expect(findButton(wrapper, 'Delete')).toBeUndefined()
    expect(dialog.find('input[type="text"]').attributes('disabled')).toBeDefined()
  })
})

describe('create and edit flows', () => {
  it('creates an event with href null and refreshes the grid', async () => {
    const wrapper = await mountView()
    await wrapper.find('[data-date="2026-10-08"] .ph-sched-cell__date').trigger('click')
    await flushPromises() // the dialog is an async component
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.exists()).toBe(true)

    await dialog.find('input[type="text"]').setValue('Planning call')
    listEvents.mockClear()
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(saveEvent).toHaveBeenCalledTimes(1)
    const [calendarHref, payload] = saveEvent.mock.calls[0]
    expect(calendarHref).toBe(HREF)
    expect(payload.href).toBeNull()
    expect(payload.title).toBe('Planning call')
    expect(payload.allDay).toBe(false)
    expect(payload.start).toEqual(new Date(2026, 9, 8, 9, 0))
    expect(payload.end).toEqual(new Date(2026, 9, 8, 10, 0))
    expect(payload.rrule).toBeNull()
    // The form closes and the confirmation opens, with Add to My Calendar.
    expect(wrapper.find('form').exists()).toBe(false)
    const added = wrapper.find('[role="dialog"]')
    expect(added.text()).toContain('Event added')
    expect(added.text()).toContain('Add to My Calendar')
    expect(added.find('a[href^="https://calendar.google.com/"]').exists()).toBe(true)
    expect(listEvents).toHaveBeenCalled()
    await findButton(wrapper, 'Done').trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('writes the repeat rule chosen under Repeat, in the creator\'s zone', async () => {
    const wrapper = await mountView()
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises() // the dialog is an async component
    const dialog = wrapper.find('[role="dialog"]')
    await dialog.find('input[type="text"]').setValue('Weekly sync')
    await dialog.find('select').setValue('weekly')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const [, payload] = saveEvent.mock.calls[0]
    expect(payload.rrule).toBe('FREQ=WEEKLY')
    expect(typeof payload.timezone).toBe('string')
  })

  function mountWithPeople({ canSearch = true, people = [] } = {}) {
    axios.get.mockImplementation(async (url) => {
      if (url.includes('/event-notice/recipients')) {
        return { data: { defaults: [{ uid: 'alice', displayName: 'Alice' }, { uid: 'carol', displayName: 'Carol' }], canSearch } }
      }
      if (url.includes('/event-notice/search')) return { data: { people } }
      return calendarResponse()
    })
    listEvents.mockResolvedValue([])
    saveEvent.mockImplementation(async (_href, event) => ({ ...event, uid: 'new-uid' }))
    axios.post.mockResolvedValue({ data: { sent: 3, skipped: 0 } })
    return mount(ScheduleView, { props: { projectId: 7 }, global: { stubs: { teleport: true } } })
  }

  const rowNames = (w) => w.findAll('.selectable-participant').map((r) => r.text().trim())
  const checkedNames = (w) => w.findAll('.selectable-participant').filter((r) => r.find('input').element.checked).map((r) => r.text().trim())

  it('lists the chairs and active members, all selected, and emails them after saving', async () => {
    const wrapper = mountWithPeople()
    await flushPromises()
    axios.post.mockResolvedValue({ data: { sent: 2, skipped: 0 } })
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.text()).toContain('Add all active members')
    expect(dialog.find('.ph-sched-notify__bubble').exists()).toBe(false)
    expect(rowNames(wrapper)).toEqual(['Alice', 'Carol'])
    expect(checkedNames(wrapper)).toEqual(['Alice', 'Carol'])
    expect(dialog.text()).toContain('Alice and Carol will be emailed.')
    await dialog.find('input[type="text"]').setValue('Planning call')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-notice', { eventUid: 'new-uid', uids: ['alice', 'carol'] })
    expect(wrapper.find('[role="dialog"]').text()).toContain('2 people were emailed.')
  })

  it('adds a searched person to the list, selected, and unticking the box keeps only them', async () => {
    vi.useRealTimers()
    const wrapper = mountWithPeople({ people: [{ uid: 'dana', displayName: 'Dana Outside' }] })
    await flushPromises()
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises()
    const search = wrapper.find('input[type="search"]')
    await search.setValue('dana')
    await new Promise((r) => setTimeout(r, 300))
    await flushPromises()
    expect(axios.get).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-notice/search', { params: { q: 'dana' } })
    const dana = wrapper.findAll('.selectable-participant').find((r) => r.text().includes('Dana Outside'))
    await dana.find('input').trigger('change')
    await search.setValue('')
    await flushPromises()
    expect(rowNames(wrapper)).toEqual(['Alice', 'Carol', 'Dana Outside'])
    const box = wrapper.findAllComponents({ name: 'NcCheckboxRadioSwitch' }).find((c) => c.text().includes('Add all active members'))
    box.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(checkedNames(wrapper)).toEqual(['Dana Outside'])
  })

  it('lets observers filter the list but not search other accounts', async () => {
    vi.useRealTimers()
    const wrapper = mountWithPeople({ canSearch: false })
    await flushPromises()
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').text()).toContain('Add all active members')
    const search = wrapper.find('input[type="search"]')
    await search.setValue('car')
    await new Promise((r) => setTimeout(r, 300))
    await flushPromises()
    expect(rowNames(wrapper)).toEqual(['Carol'])
    expect(axios.get.mock.calls.some(([url]) => url.includes('/event-notice/search'))).toBe(false)
  })

  it('rejects a blank title without saving', async () => {
    const wrapper = await mountView()
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises() // the dialog is an async component
    await wrapper.find('form').trigger('submit')
    expect(saveEvent).not.toHaveBeenCalled()
    expect(wrapper.find('[role="dialog"] [role="alert"]').text()).toContain('title')
  })

  it('closes from the dialog close button without saving', async () => {
    const wrapper = await mountView()
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises() // the dialog is an async component
    // NcDialog's own close (X) button, as in Talk.
    await wrapper.find('[role="dialog"] button[aria-label="Close"]').trigger('click')
    await flushPromises()
    await new Promise((r) => setTimeout(r, 400)) // NcDialog closes after its fade-out
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(saveEvent).not.toHaveBeenCalled()
  })
})

describe('delete flow', () => {
  it('requires an inline confirm before calling deleteEvent', async () => {
    const existing = ev({
      title: 'Old meeting',
      href: '/remote.php/dav/calendars/bob/x/old.ics',
      etag: '"etag-1"',
      start: new Date(2026, 9, 12, 14, 0),
      end: new Date(2026, 9, 12, 15, 0),
    })
    const wrapper = await mountView({ events: [existing] })
    await wrapper.find('[data-date="2026-10-12"] .ph-sched-chip').trigger('click')
    await flushPromises() // the dialog is an async component

    await findButton(wrapper, 'Delete').trigger('click')
    expect(deleteEvent).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Delete this event?')

    await findButton(wrapper, 'Confirm delete').trigger('click')
    await flushPromises()
    expect(deleteEvent).toHaveBeenCalledWith('/remote.php/dav/calendars/bob/x/old.ics', '"etag-1"')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('edits an existing event through saveEvent with its href', async () => {
    const existing = ev({
      title: 'Old',
      href: '/remote.php/dav/calendars/bob/x/old.ics',
      etag: '"etag-2"',
      start: new Date(2026, 9, 12, 14, 0),
      end: new Date(2026, 9, 12, 15, 0),
    })
    const wrapper = await mountView({ events: [existing] })
    await wrapper.find('[data-date="2026-10-12"] .ph-sched-chip').trigger('click')
    await flushPromises() // the dialog is an async component
    const title = wrapper.find('[role="dialog"] input[type="text"]')
    await title.setValue('Renamed')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const [, payload] = saveEvent.mock.calls[0]
    expect(payload.href).toBe('/remote.php/dav/calendars/bob/x/old.ics')
    expect(payload.etag).toBe('"etag-2"')
    expect(payload.title).toBe('Renamed')
  })

  it('makes recurring events read-only with an Edit in Calendar link', async () => {
    const wrapper = await mountView({
      events: [ev({ title: 'Series', href: '/remote.php/dav/calendars/bob/x/s.ics', recurring: true, start: new Date(2026, 9, 5, 10, 0), end: new Date(2026, 9, 5, 11, 0) })],
    })
    await wrapper.find('[data-date="2026-10-05"] .ph-sched-chip').trigger('click')
    await flushPromises() // the dialog is an async component
    const dlg = wrapper.find('[role="dialog"]')
    expect(dlg.text()).toContain('read-only here')
    expect(dlg.find('input[type="text"]').attributes('disabled')).toBeDefined()
    expect(dlg.text()).not.toContain('Delete')
    expect(dlg.find('button[type="submit"]').exists()).toBe(false)
    const a = dlg.find('a.calendar-meeting__link')
    expect(a.text()).toBe('Edit in Calendar')
    expect(a.attributes('href')).toContain('/apps/calendar/dayGridMonth/now/edit/sidebar/')
  })
})

describe('invitees on an existing event', () => {
  const HREF_EV = '/remote.php/dav/calendars/bob/x/talk.ics'
  const CAROL = { email: 'carol@example.org', name: 'Carol' }

  function meeting(overrides = {}) {
    return ev({
      title: 'Board meeting',
      href: HREF_EV,
      etag: '"m1"',
      start: new Date(2026, 9, 12, 14, 0),
      end: new Date(2026, 9, 12, 15, 0),
      organizer: CAROL,
      attendees: [
        { email: 'carol@example.org', name: 'Carol', partstat: 'ACCEPTED', role: 'CHAIR', cutype: 'INDIVIDUAL' },
        { email: 'ana@example.org', name: 'Ana', partstat: 'ACCEPTED', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
        { email: 'bea@example.org', name: 'Bea', partstat: 'DECLINED', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
        { email: 'cyd@example.org', name: '', partstat: 'NEEDS-ACTION', role: 'REQ-PARTICIPANT', cutype: 'INDIVIDUAL' },
      ],
      ...overrides,
    })
  }

  // me: the viewer; people: what the addresses endpoint resolves (uid -> { displayName, email }).
  async function mountMeeting({ event = meeting(), me = { uid: 'carol', displayName: 'Carol', email: 'Carol@Example.org' }, people = {}, events, open = true, canSearch = true, found = [] } = {}) {
    axios.get.mockImplementation(async (url) => {
      if (url.includes('/event-notice/recipients')) {
        return { data: { defaults: [{ uid: 'dee', displayName: 'Dee' }, { uid: 'eve', displayName: 'Eve' }], canSearch } }
      }
      if (url.includes('/event-notice/search')) return { data: { people: found } }
      return calendarResponse()
    })
    axios.post.mockImplementation(async (url, body) => {
      if (url.includes('/event-invite/addresses')) {
        const emails = body.emails || []
        const hit = (e) => Object.entries(people).find(([, p]) => p.email.toLowerCase() === e.toLowerCase())
        return {
          data: {
            me,
            people: [
              ...body.uids.filter((u) => people[u]).map((u) => ({ uid: u, ...people[u] })),
              ...emails.filter(hit).map((e) => ({ uid: hit(e)[0], ...hit(e)[1] })),
            ],
            unresolved: [...body.uids.filter((u) => !people[u]), ...emails.filter((e) => !hit(e))],
          },
        }
      }
      return { data: {} }
    })
    listEvents.mockResolvedValue(events ?? [event])
    const wrapper = mount(ScheduleView, { props: { projectId: 7 }, global: { stubs: { teleport: true } } })
    await flushPromises()
    if (open) {
      await wrapper.find('[data-date="2026-10-12"] .ph-sched-chip').trigger('click')
      await flushPromises()
    }
    return wrapper
  }

  const invitees = (w) => w.findAll('.invitee').map((r) => `${r.find('.selectable-participant__content-name').text()} ${r.find('.invitee__status').text()}`)
  const pickRow = (w, name) => w.findAll('.selectable-participant').filter((r) => !r.classes('invitee')).find((r) => r.text().includes(name))

  it('lists the attendees with their replies, the organizer apart, and nobody pre-selected to add', async () => {
    const wrapper = await mountMeeting()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.text()).toContain('Invitees')
    expect(dialog.text()).toContain('Organizer: Carol')
    expect(invitees(wrapper)).toEqual(['Ana Accepted', 'Bea Declined', 'cyd@example.org Awaiting reply'])
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-invite/addresses', { uids: [] })
    expect(dialog.text()).toContain('Invite people')
    expect(dialog.text()).not.toContain('Email people')
    const picks = wrapper.findAll('.selectable-participant').filter((r) => !r.classes('invitee'))
    expect(picks.map((r) => r.text().trim())).toEqual(['Dee', 'Eve'])
    expect(picks.every((r) => !r.find('input').element.checked)).toBe(true)
  })

  it('adds and removes invitees: resolves only the added uids and saves attendee changes', async () => {
    const wrapper = await mountMeeting({ people: { dee: { displayName: 'Dee Doe', email: 'dee@example.org' } } })
    await findButton(wrapper, 'Remove').trigger('click')
    expect(invitees(wrapper)[0]).toBe('Ana Will be removed')
    await pickRow(wrapper, 'Dee').find('input').trigger('change')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Saving sends a calendar invitation to Dee, who can accept or decline. Ana will get a cancellation.')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-invite/addresses', { uids: ['dee'], emails: [] })
    const [, payload] = saveEvent.mock.calls[0]
    expect(payload.href).toBe(HREF_EV)
    expect(payload.etag).toBe('"m1"')
    expect(payload.attendeeChanges).toEqual({
      add: [{ email: 'dee@example.org', name: 'Dee Doe' }],
      remove: ['ana@example.org'],
      organizer: null,
    })
    expect(payload.invite).toBeUndefined()
    // Nextcloud sends the invitations; no ProjectHub notice email.
    expect(axios.post.mock.calls.some(([url]) => url.endsWith('/event-notice'))).toBe(false)
    expect(wrapper.text()).toContain('Calendar invitation sent to 1 person. 1 person was removed and will get a cancellation.')
  })

  it('Keep undoes a removal; saving with no changes writes no attendee changes', async () => {
    const wrapper = await mountMeeting()
    await findButton(wrapper, 'Remove').trigger('click')
    await findButton(wrapper, 'Keep').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent.mock.calls[0][1].attendeeChanges).toBeUndefined()
  })

  it('makes the viewer ORGANIZER when an event without one gets its first invitee', async () => {
    const wrapper = await mountMeeting({
      event: meeting({ organizer: null, attendees: [] }),
      me: { uid: 'kim', displayName: 'Kim Lee', email: 'kim@example.org' },
      people: { eve: { displayName: 'Eve', email: 'eve@example.org' } },
    })
    expect(wrapper.find('[role="dialog"]').text()).toContain('No one is invited yet.')
    await pickRow(wrapper, 'Eve').find('input').trigger('change')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent.mock.calls[0][1].attendeeChanges).toEqual({
      add: [{ email: 'eve@example.org', name: 'Eve' }],
      remove: [],
      organizer: { email: 'kim@example.org', name: 'Kim Lee' },
    })
  })

  it('anyone who can edit the event may search by any part of a name or address (1.42.1)', async () => {
    const wrapper = await mountMeeting({
      canSearch: false,
      found: [{ uid: 'admin2', displayName: 'Alex Example', email: 'alex@example.org' }],
      people: { admin2: { displayName: 'Alex Example', email: 'alex@example.org' } },
    })
    vi.useRealTimers() // the search debounce needs real timers; the month is already on screen
    const search = wrapper.find('input[type="search"]')
    expect(search.attributes('placeholder')).toBe('Search by name or email address')
    // Part of a name is searched too, for anyone who can edit the event.
    await search.setValue('Winif')
    await new Promise((r) => setTimeout(r, 300))
    await flushPromises()
    expect(axios.get).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-notice/search', { params: { q: 'Winif' } })
    await search.setValue('Alex@Example.org')
    await new Promise((r) => setTimeout(r, 300))
    await flushPromises()
    expect(axios.get).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-notice/search', { params: { q: 'Alex@Example.org' } })
    await pickRow(wrapper, 'Alex Example').find('input').trigger('change')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/apps/projecthub/api/p/7/event-invite/addresses', { uids: [], emails: ['alex@example.org'] })
    expect(saveEvent.mock.calls[0][1].attendeeChanges.add).toEqual([{ email: 'alex@example.org', name: 'Alex Example' }])
  })

  it('refuses to save when someone picked cannot be invited', async () => {
    const wrapper = await mountMeeting({ people: {} })
    await pickRow(wrapper, 'Eve').find('input').trigger('change')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent).not.toHaveBeenCalled()
    expect(wrapper.find('[role="dialog"]').text()).toContain('Eve cannot be invited')
  })

  it('is read-only when someone else organizes the event', async () => {
    const wrapper = await mountMeeting({ me: { uid: 'zed', displayName: 'Zed', email: 'zed@example.org' } })
    const dialog = wrapper.find('[role="dialog"]')
    expect(invitees(wrapper)).toHaveLength(3)
    expect(dialog.text()).toContain('Only the organizer, Carol, can change who is invited.')
    expect(findButton(wrapper, 'Remove')).toBeUndefined()
    expect(dialog.text()).not.toContain('Invite people')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent.mock.calls[0][1].attendeeChanges).toBeUndefined()
  })

  it('on a conflict, says so and reopens the event as it is now', async () => {
    const changed = meeting({ title: 'Board meeting (moved)', etag: '"m2"' })
    const wrapper = await mountMeeting()
    listEvents.mockResolvedValue([changed])
    saveEvent.mockRejectedValueOnce(Object.assign(new Error('changed'), { conflict: true }))
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.text()).toContain('Someone else changed this event')
    expect(dialog.find('input[type="text"]').element.value).toBe('Board meeting (moved)')
    expect(listEvents).toHaveBeenCalledTimes(2)
  })

  it('shows no invitee controls on a repeating event', async () => {
    const wrapper = await mountMeeting({ event: meeting({ recurring: true, rrule: 'FREQ=WEEKLY' }) })
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.text()).not.toContain('Invitees')
    expect(dialog.text()).not.toContain('Invite people')
    expect(axios.post).not.toHaveBeenCalled()
  })

  it('creating an event still uses the notice email, never attendee changes', async () => {
    const wrapper = await mountMeeting({ events: [], open: false })
    await findButton(wrapper, 'Add event').trigger('click')
    await flushPromises()
    await wrapper.find('[role="dialog"] input[type="text"]').setValue('New')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent.mock.calls[0][1].attendeeChanges).toBeUndefined()
    expect(wrapper.text()).not.toContain('Invitees')
  })
})

describe('month debounce, abort and cache', () => {
  const next = (w) => w.find('[aria-label="Next month"]').trigger('click')
  const prev = (w) => w.find('[aria-label="Previous month"]').trigger('click')

  beforeEach(() => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(2026, 9, 22, 12, 0))
  })

  it('5 rapid next-month clicks fetch once, for the final month; the label moves at once', async () => {
    const wrapper = await mountView()
    listEvents.mockClear()
    for (let i = 0; i < 5; i++) await next(wrapper)
    expect(wrapper.find('.ph-sched__title').text()).toContain('March')
    expect(listEvents).not.toHaveBeenCalled()
    await advanceMonth()
    await flushPromises()
    expect(listEvents).toHaveBeenCalledTimes(1)
    // March 2027 grid: Mon 1 Mar through Sun 4 Apr.
    expect(listEvents).toHaveBeenCalledWith(HREF, new Date(2027, 2, 1), new Date(2027, 3, 5), expect.anything())
  })

  it('aborts a superseded in-flight REPORT and ignores its cancellation', async () => {
    const wrapper = await mountView()
    const signals = []
    listEvents.mockImplementation((_h, _s, _e, opts) => new Promise((_res, rej) => {
      signals.push(opts.signal)
      opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', name: 'CanceledError' })))
    }))
    await next(wrapper)
    await advanceMonth()
    expect(signals).toHaveLength(1)
    await next(wrapper)
    await flushPromises()
    expect(signals[0].aborted).toBe(true)
    expect(wrapper.text()).not.toContain('Could not load events')
    await advanceMonth()
    expect(signals).toHaveLength(2)
    expect(signals[1].aborted).toBe(false)
    expect(wrapper.text()).not.toContain('Could not load events')
  })

  it('a real failure of the current request still shows the error', async () => {
    const wrapper = await mountView()
    listEvents.mockRejectedValue(new Error('boom'))
    await next(wrapper)
    await advanceMonth()
    await flushPromises()
    expect(wrapper.text()).toContain('Could not load events')
  })

  it('a month seen within the TTL renders from cache with no REPORT; after the TTL it refetches in the background', async () => {
    const cached = ev({ title: 'Cached', start: new Date(2026, 9, 7, 9), end: new Date(2026, 9, 7, 10) })
    const wrapper = await mountView({ events: [cached] })
    await next(wrapper)
    await advanceMonth()
    await flushPromises()
    listEvents.mockClear()
    await prev(wrapper)
    await advanceMonth()
    await flushPromises()
    expect(listEvents).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Cached')

    await next(wrapper)
    await advanceMonth()
    vi.setSystemTime(Date.now() + RANGE_CACHE_TTL_MS + 1000)
    listEvents.mockResolvedValue([ev({ title: 'Fresh', start: new Date(2026, 9, 8, 9), end: new Date(2026, 9, 8, 10) })])
    await prev(wrapper)
    expect(wrapper.text()).toContain('Cached') // shown at once
    await advanceMonth()
    await flushPromises()
    expect(listEvents).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('Fresh')
  })

  it('saving an event invalidates the cache', async () => {
    const wrapper = await mountView()
    await next(wrapper)
    await advanceMonth()
    await flushPromises()
    await prev(wrapper)
    await advanceMonth()
    await flushPromises()
    // Create via a day cell in the current (October) month.
    await wrapper.find('[data-date="2026-10-14"] .ph-sched-cell__date').trigger('click')
    await flushPromises()
    listEvents.mockClear()
    await wrapper.find('[role="dialog"] input[type="text"]').setValue('Brand new')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(saveEvent).toHaveBeenCalled()
    expect(listEvents).toHaveBeenCalledTimes(1) // reload of the current range
    listEvents.mockClear()
    await next(wrapper)
    await advanceMonth()
    await flushPromises()
    expect(listEvents).toHaveBeenCalledTimes(1) // November was cached before the save, now refetched
  })

  it('initial mount: calendar GET then exactly one REPORT', async () => {
    await mountView()
    expect(axios.get).toHaveBeenCalledTimes(1)
    expect(listEvents).toHaveBeenCalledTimes(1)
  })

  it('under KeepAlive: no double fetch on mount, background revalidate on reactivation, abort on deactivation', async () => {
    const { defineComponent, h, KeepAlive, ref } = await import('vue')
    axios.get.mockResolvedValue(calendarResponse())
    listEvents.mockResolvedValue([])
    const shown = ref(true)
    const Host = defineComponent({
      setup: () => () => h(KeepAlive, null, [shown.value ? h(ScheduleView, { projectId: 7 }) : h('div')]),
    })
    mount(Host, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(listEvents).toHaveBeenCalledTimes(1)

    const signals = []
    listEvents.mockImplementation((_h, _s, _e, opts) => new Promise(() => signals.push(opts.signal)))
    shown.value = false
    await flushPromises()
    shown.value = true
    await flushPromises()
    expect(listEvents).toHaveBeenCalledTimes(2) // background revalidate, bypassing the TTL
    shown.value = false
    await flushPromises()
    expect(signals[0].aborted).toBe(true)
  })

  it('closes the teleported dialogs when a KeepAlive host deactivates', async () => {
    const { defineComponent, h, KeepAlive, ref } = await import('vue')
    axios.get.mockResolvedValue(calendarResponse())
    listEvents.mockResolvedValue([])
    const shown = ref(true)
    const Host = defineComponent({
      setup: () => () => h(KeepAlive, null, [shown.value ? h(ScheduleView, { projectId: 7 }) : h('div')]),
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await flushPromises()
    await wrapper.find('[data-date="2026-10-08"] .ph-sched-cell__date').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    shown.value = false
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    wrapper.unmount()
  })

  it('a reactivation reload is a normal load when no events have ever loaded', async () => {
    const { defineComponent, h, KeepAlive, ref } = await import('vue')
    axios.get.mockResolvedValue(calendarResponse())
    const signals = []
    // The initial REPORT never settles; deactivation aborts it.
    listEvents.mockImplementation((_h, _s, _e, opts) => new Promise(() => signals.push(opts.signal)))
    const shown = ref(true)
    const Host = defineComponent({
      setup: () => () => h(KeepAlive, null, [shown.value ? h(ScheduleView, { projectId: 7 }) : h('div')]),
    })
    const wrapper = mount(Host, { global: { stubs: { teleport: true } } })
    await flushPromises()
    shown.value = false
    await flushPromises()
    expect(signals[0].aborted).toBe(true)
    listEvents.mockRejectedValue(new Error('boom'))
    shown.value = true
    await flushPromises()
    expect(wrapper.text()).toContain('Could not load events')
  })

  it('aborts in-flight work on unmount', async () => {
    const wrapper = await mountView()
    let sig
    listEvents.mockImplementation((_h, _s, _e, opts) => new Promise(() => { sig = opts.signal }))
    await next(wrapper)
    await advanceMonth()
    wrapper.unmount()
    expect(sig.aborted).toBe(true)
  })
})

// @vitest-environment jsdom
// Request-count scenarios for the project schedule (nc-metrics). Only the network boundary is
// mocked (@nextcloud/axios); the real caldav.js REPORT and iCal parsing run, so the counts are
// what the browser would send. Counts feed scripts/perf/nc-metrics.mjs via recordMetric().
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import axios from '@nextcloud/axios'
import { recordMetric } from '../lib/testMetrics.js'
import { MONTH_DEBOUNCE_MS } from './rangeCache.js'
import ScheduleView from './ScheduleView.vue'
import './EventDialog.vue'
import './EventAdded.vue'

vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (path) => path }))

const HREF = '/remote.php/dav/calendars/bob/x/'

// Fifteen single-day events in October 2026, served as a 207 multistatus the way the REPORT does.
function ics(i) {
  const day = String(1 + i).padStart(2, '0')
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT',
    `UID:ev-${i}@test`, `SUMMARY:Event ${i}`, `DTSTART:202610${day}T090000Z`, `DTEND:202610${day}T100000Z`,
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')
}
function multistatus(n) {
  const responses = Array.from({ length: n }, (_, i) => (
    `<d:response><d:href>${HREF}ev-${i}.ics</d:href><d:propstat><d:prop><d:getetag>"e${i}"</d:getetag>` +
    `<c:calendar-data xmlns:c="urn:ietf:params:xml:ns:caldav">${ics(i)}</c:calendar-data>` +
    '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  ))
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`
}

// Every request the view makes, whatever verb: the calendar lookup is a GET, the REPORT goes through request().
const requestCount = () => axios.get.mock.calls.length + axios.post.mock.calls.length + axios.request.mock.calls.length

const settle = () => new Promise((r) => setTimeout(r, MONTH_DEBOUNCE_MS + 30))

function mountView() {
  return mount(ScheduleView, { props: { projectId: 7 }, global: { stubs: { teleport: true } } })
}

beforeEach(() => {
  vi.clearAllMocks()
  // Only Date is faked so promises and the debounce timer run for real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 22, 12, 0))
  axios.get.mockResolvedValue({ data: { href: HREF, writable: true, name: 'Project' } })
  axios.request.mockImplementation(async () => ({ data: multistatus(15) }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('schedule request metrics', () => {
  it('mounts a month with 15 events in two requests (calendar lookup + one REPORT)', async () => {
    const wrapper = mountView()
    await flushPromises()
    const n = requestCount()
    recordMetric('schedule.mount', n)
    expect(wrapper.text()).toContain('Event 14')
    expect(n).toBeLessThanOrEqual(2)
    wrapper.unmount()
  })

  it('three quick next-month clicks cost at most one REPORT after the debounce', async () => {
    const wrapper = mountView()
    await flushPromises()
    const before = requestCount()
    for (let i = 0; i < 3; i++) await wrapper.find('[aria-label="Next month"]').trigger('click')
    await settle()
    await flushPromises()
    const n = requestCount() - before
    recordMetric('schedule.monthNav3', n)
    expect(n).toBeLessThanOrEqual(1)
    wrapper.unmount()
  })

  it('next then back within a minute: only the new month is fetched, the way back is cached', async () => {
    const wrapper = mountView()
    await flushPromises()
    const before = requestCount()
    await wrapper.find('[aria-label="Next month"]').trigger('click')
    await settle()
    await flushPromises()
    await wrapper.find('[aria-label="Previous month"]').trigger('click')
    await settle()
    await flushPromises()
    const n = requestCount() - before
    recordMetric('schedule.monthBack', n)
    expect(n).toBeLessThanOrEqual(1)
    expect(wrapper.text()).toContain('Event 14')
    wrapper.unmount()
  })
})

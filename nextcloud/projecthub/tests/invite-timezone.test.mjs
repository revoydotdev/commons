// Meeting invite time text (overlay/src/utils/inviteTimezone.ts): UTC first, then the recipient's
// zone, else the organiser's, else UTC only. Run with: node --experimental-strip-types --test tests/invite-timezone.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { formatInviteTime, pickInviteZone, TZ_SETTINGS_URL, timezoneHint } from '../../spreed-project-chat/overlay/src/utils/inviteTimezone.ts'

const winter = new Date('2026-01-15T10:00:00Z')

test('recipient zone set: UTC then the recipient local time', () => {
  assert.equal(
    formatInviteTime({ start: winter, recipientZone: 'America/New_York', organiserZone: 'Europe/Berlin' }),
    '15 Jan 2026, 10:00 UTC / 15 Jan 2026, 05:00 America/New_York',
  )
})

test('recipient unset falls back to the organiser zone', () => {
  assert.equal(
    formatInviteTime({ start: winter, recipientZone: null, organiserZone: 'America/New_York' }),
    '15 Jan 2026, 10:00 UTC / 15 Jan 2026, 05:00 America/New_York',
  )
  assert.equal(pickInviteZone(undefined, 'America/New_York'), 'America/New_York')
})

test('all zones unset gives UTC only', () => {
  assert.equal(formatInviteTime({ start: winter }), '15 Jan 2026, 10:00 UTC')
  assert.equal(formatInviteTime({ start: winter, organiserZone: 'Etc/UTC' }), '15 Jan 2026, 10:00 UTC')
})

test('an invalid zone is ignored and does not throw', () => {
  assert.equal(formatInviteTime({ start: winter, recipientZone: 'Not/AZone' }), '15 Jan 2026, 10:00 UTC')
  assert.equal(
    formatInviteTime({ start: winter, recipientZone: 'Not/AZone', organiserZone: 'Europe/Berlin' }),
    '15 Jan 2026, 10:00 UTC / 15 Jan 2026, 11:00 Europe/Berlin',
  )
})

test('DST boundary: the local offset follows the date, UTC does not move', () => {
  // US DST starts 2026-03-08; New York is UTC-5 before, UTC-4 after.
  const before = new Date('2026-03-08T06:30:00Z')
  const after = new Date('2026-03-08T08:30:00Z')
  assert.match(formatInviteTime({ start: before, recipientZone: 'America/New_York' }), /06:30 UTC \/ .*01:30 America\/New_York/)
  assert.match(formatInviteTime({ start: after, recipientZone: 'America/New_York' }), /08:30 UTC \/ .*04:30 America\/New_York/)
})

test('a timed range shows both ends in UTC and local', () => {
  const end = new Date('2026-01-15T11:30:00Z')
  assert.equal(
    formatInviteTime({ start: winter, end, recipientZone: 'America/New_York' }),
    '15 Jan 2026, 10:00 – 11:30 UTC / 15 Jan 2026, 05:00 – 06:30 America/New_York',
  )
})

test('full-day event shows the date only, with no clock time or zone', () => {
  const day = new Date('2026-01-15T00:00:00Z')
  const out = formatInviteTime({ start: day, allDay: true, recipientZone: 'America/New_York' })
  assert.equal(out, '15 Jan 2026')
  assert.doesNotMatch(out, /UTC|:/)
})

test('the settings link targets the timezone field', () => {
  assert.equal(TZ_SETTINGS_URL, '/settings/user#vue-timezone-section')
  assert.equal(timezoneHint().href, TZ_SETTINGS_URL)
})

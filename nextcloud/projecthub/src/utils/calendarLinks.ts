/**
 * Add-to-calendar link builders: Google, Outlook (live + Microsoft 365) and an .ics file.
 *
 * No dependencies on purpose. This exact file is also shipped into the patched Talk build
 * (nextcloud-apps/spreed-project-chat/overlay/src/utils/calendarLinks.ts, kept byte-identical by a
 * test), and nextcloud-apps/projecthub/lib/Mail/CalendarLinks.php mirrors it for invitation
 * emails. All three are checked against nextcloud-apps/projecthub/tests/fixtures/calendar-links.json.
 *
 * Conventions:
 * - Timed events are sent in UTC (YYYYMMDDTHHMMSSZ).
 * - All-day events use calendar dates taken from the UTC fields of `start` / `end`, and `end` is
 *   exclusive, as in iCalendar. A missing end means one day.
 * - `rrule` is an RFC 5545 recurrence rule without the "RRULE:" prefix. Google and the .ics carry
 *   it; Outlook deeplinks cannot, so use the .ics for recurring events in Outlook.
 */

export interface CalendarEvent {
	title: string
	start: Date
	/** Exclusive for all-day events. Defaults to one hour (timed) or one day (all-day). */
	end?: Date | null
	allDay?: boolean
	description?: string
	location?: string
	/** The join link. Added to the description and used as the .ics URL. */
	url?: string
	rrule?: string | null
	/** IANA zone: Google's ctz, and the zone of a recurring .ics so repeats hold local time. */
	timezone?: string
	uid?: string
}

export type OutlookFlavour = 'live' | 'office365'

const ONE_HOUR = 60 * 60 * 1000
const ONE_DAY = 24 * ONE_HOUR

function pad(value: number, length = 2): string {
	return String(value).padStart(length, '0')
}

/** 20261114T150000Z */
export function formatUtc(date: Date): string {
	return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/** 20261114, from the UTC fields. */
export function formatDateOnly(date: Date): string {
	return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
}

/** 2026-11-14T15:00:00Z (what the Outlook deeplinks take). */
function isoUtc(date: Date): string {
	return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** 2026-11-14, from the UTC fields. */
function isoDateOnly(date: Date): string {
	return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

/** 20261114T090000, the wall clock of `date` in `timezone`. */
function formatLocal(date: Date, timezone: string): string {
	const parts: Record<string, string> = {}
	for (const part of new Intl.DateTimeFormat('en-US', {
		timeZone: timezone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	}).formatToParts(date)) {
		parts[part.type] = part.value
	}
	return `${parts.year}${parts.month}${parts.day}T${parts.hour}${parts.minute}${parts.second}`
}

function resolveEnd(event: CalendarEvent): Date {
	if (event.end && event.end.getTime() > event.start.getTime()) {
		return event.end
	}
	return new Date(event.start.getTime() + (event.allDay ? ONE_DAY : ONE_HOUR))
}

/** The description with the join link on its own line, unless the description already has it. */
export function descriptionWithLink(event: CalendarEvent): string {
	const description = (event.description ?? '').trim()
	if (!event.url || description.includes(event.url)) {
		return description
	}
	const join = `Join: ${event.url}`
	return description ? `${description}\n\n${join}` : join
}

function query(params: Array<[string, string | undefined]>): string {
	return params
		.filter(([, value]) => value !== undefined && value !== '')
		.map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`)
		.join('&')
}

function dates(event: CalendarEvent): string {
	const end = resolveEnd(event)
	return event.allDay
		? `${formatDateOnly(event.start)}/${formatDateOnly(end)}`
		: `${formatUtc(event.start)}/${formatUtc(end)}`
}

export function googleCalendarUrl(event: CalendarEvent): string {
	const qs = query([
		['action', 'TEMPLATE'],
		['text', event.title],
		['dates', dates(event)],
		['details', descriptionWithLink(event)],
		['location', event.location || event.url],
		['ctz', event.timezone],
		['recur', event.rrule ? `RRULE:${event.rrule}` : undefined],
	])
	return `https://calendar.google.com/calendar/render?${qs}`
}

export function outlookCalendarUrl(event: CalendarEvent, flavour: OutlookFlavour = 'live'): string {
	const end = resolveEnd(event)
	const host = flavour === 'office365' ? 'outlook.office.com' : 'outlook.live.com'
	const qs = query([
		['path', '/calendar/action/compose'],
		['rru', 'addevent'],
		['subject', event.title],
		['startdt', event.allDay ? isoDateOnly(event.start) : isoUtc(event.start)],
		['enddt', event.allDay ? isoDateOnly(end) : isoUtc(end)],
		['allday', event.allDay ? 'true' : undefined],
		['body', descriptionWithLink(event)],
		['location', event.location || event.url],
	])
	return `https://${host}/calendar/0/deeplink/compose?${qs}`
}

function escapeText(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/;/g, '\\;')
		.replace(/,/g, '\\,')
		.replace(/\r\n|\r|\n/g, '\\n')
}

/** Fold a content line at 75 octets, continuing with CRLF + space (RFC 5545 3.1). */
function fold(line: string): string {
	const encoder = new TextEncoder()
	if (encoder.encode(line).length <= 75) {
		return line
	}
	const out: string[] = []
	let current = ''
	let bytes = 0
	for (const char of line) {
		const size = encoder.encode(char).length
		// Continuation lines carry a leading space, so they hold 74 octets of content.
		const limit = out.length === 0 ? 75 : 74
		if (bytes + size > limit) {
			out.push(current)
			current = ''
			bytes = 0
		}
		current += char
		bytes += size
	}
	out.push(current)
	return out.join('\r\n ')
}

/** A calendar file the browser or an email link can hand to Apple Calendar, Outlook, etc. */
export function buildIcs(event: CalendarEvent, now: Date = new Date()): string {
	const end = resolveEnd(event)
	const uid = event.uid || `${formatUtc(event.start)}-${Math.abs(hash(event.title + (event.url ?? '')))}@example.org`
	const lines = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//Plinth//Meeting invitation//EN',
		'CALSCALE:GREGORIAN',
		'METHOD:PUBLISH',
		'BEGIN:VEVENT',
		`UID:${uid}`,
		`DTSTAMP:${formatUtc(now)}`,
	]
	if (event.allDay) {
		lines.push(`DTSTART;VALUE=DATE:${formatDateOnly(event.start)}`, `DTEND;VALUE=DATE:${formatDateOnly(end)}`)
	} else if (event.rrule && event.timezone) {
		// A repeating UTC time drifts an hour across daylight saving; local time in a zone does not.
		lines.push(
			`DTSTART;TZID=${event.timezone}:${formatLocal(event.start, event.timezone)}`,
			`DTEND;TZID=${event.timezone}:${formatLocal(end, event.timezone)}`,
		)
	} else {
		lines.push(`DTSTART:${formatUtc(event.start)}`, `DTEND:${formatUtc(end)}`)
	}
	if (event.rrule) {
		lines.push(`RRULE:${event.rrule}`)
	}
	lines.push(`SUMMARY:${escapeText(event.title)}`)
	const description = descriptionWithLink(event)
	if (description) {
		lines.push(`DESCRIPTION:${escapeText(description)}`)
	}
	const location = event.location || event.url
	if (location) {
		lines.push(`LOCATION:${escapeText(location)}`)
	}
	if (event.url) {
		lines.push(`URL:${event.url}`)
	}
	lines.push('END:VEVENT', 'END:VCALENDAR')
	return lines.map(fold).join('\r\n') + '\r\n'
}

/** Small stable 32-bit hash (not for security): gives a repeatable UID per event. */
function hash(value: string): number {
	let h = 0
	for (let i = 0; i < value.length; i++) {
		h = ((h << 5) - h + value.charCodeAt(i)) | 0
	}
	return h
}

export function icsFilename(event: CalendarEvent): string {
	const slug = event.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
	return `${slug || 'meeting'}.ics`
}

export type Recurrence = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'custom'

export interface RecurrenceInput {
	recurrence?: Recurrence | string | null
	/** Custom only: 1 to 99. */
	interval?: number | null
	/** Custom only: 'days' | 'weeks'. */
	unit?: string | null
	/** Last possible occurrence, inclusive. */
	until?: Date | null
}

export const CUSTOM_INTERVAL_MIN = 1
export const CUSTOM_INTERVAL_MAX = 99

/**
 * RFC 5545 rule for a repeat choice, or null for "does not repeat" and for anything invalid.
 * Mirrors MeetingRecurrence::rrule() in the Talk patch.
 */
export function rruleFor({ recurrence, interval, unit, until }: RecurrenceInput): string | null {
	let rule: string
	switch (recurrence) {
		case 'daily': rule = 'FREQ=DAILY'; break
		case 'weekly': rule = 'FREQ=WEEKLY'; break
		case 'biweekly': rule = 'FREQ=WEEKLY;INTERVAL=2'; break
		case 'monthly': rule = 'FREQ=MONTHLY'; break
		case 'custom': {
			if (!Number.isInteger(interval) || (interval as number) < CUSTOM_INTERVAL_MIN || (interval as number) > CUSTOM_INTERVAL_MAX) {
				return null
			}
			if (unit !== 'days' && unit !== 'weeks') {
				return null
			}
			rule = `FREQ=${unit === 'days' ? 'DAILY' : 'WEEKLY'};INTERVAL=${interval}`
			break
		}
		default: return null
	}
	return until ? `${rule};UNTIL=${formatUtc(until)}` : rule
}

const FREQ_WORDS: Record<string, [string, string, string]> = {
	DAILY: ['Daily', 'day', 'days'],
	WEEKLY: ['Weekly', 'week', 'weeks'],
	MONTHLY: ['Monthly', 'month', 'months'],
}

/** "Daily", "Every 3 days", "Weekly until Nov 30, 2026". Null when there is no rule. */
export function describeRrule(rrule: string | null | undefined, locale = 'en-US', timezone?: string): string | null {
	if (!rrule) {
		return null
	}
	const parts: Record<string, string> = {}
	for (const piece of rrule.split(';')) {
		const [key, value] = piece.split('=')
		parts[key] = value
	}
	const words = FREQ_WORDS[parts.FREQ]
	if (!words) {
		return null
	}
	const interval = parts.INTERVAL ? parseInt(parts.INTERVAL, 10) : 1
	let text = interval > 1 ? `Every ${interval} ${words[2]}` : words[0]
	if (interval === 2 && parts.FREQ === 'WEEKLY') {
		text = 'Every 2 weeks'
	}
	if (parts.UNTIL) {
		const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL)
		if (m) {
			const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12))
			text += ` until ${date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })}`
		}
	}
	return text
}

export interface InviteTextOptions {
	/** Pre-formatted "Fri, Nov 14, 2026, 9:00 - 10:00 AM CST", in the viewer's language. */
	when: string
	organizer?: string
	/** Pre-formatted recurrence, e.g. describeRrule(). */
	repeats?: string | null
}

/** The plain-text invitation that "Copy invitation" puts on the clipboard. */
export function plainTextInvite(event: CalendarEvent, options: InviteTextOptions): string {
	const lines: string[] = []
	if (options.organizer) {
		lines.push(`${options.organizer} is inviting you to a meeting.`, '')
	}
	lines.push(`Topic: ${event.title}`, `Time: ${options.when}`)
	if (options.repeats) {
		lines.push(`Repeats: ${options.repeats}`)
	}
	if (event.url) {
		lines.push('', 'Join the meeting:', event.url)
	}
	const description = (event.description ?? '').trim()
	if (description) {
		lines.push('', description)
	}
	return lines.join('\n')
}

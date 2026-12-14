/**
 * Meeting invite time text: UTC first, then the recipient's local zone.
 *
 * Pure on purpose: no network, no globals beyond Intl, so the tests can pin every case. The
 * recipient zone is core/timezone when set, else the organiser's, else omitted (UTC only).
 */

export const TZ_SETTINGS_URL = '/settings/user#vue-timezone-section'

export interface InviteTimeInput {
	start: Date
	/** Exclusive. Omitted or equal to start means a single instant. */
	end?: Date | null
	allDay?: boolean
	locale?: string
	/** The recipient's core/timezone, if set. */
	recipientZone?: string | null
	/** The organiser's core/timezone, if set. Used only when the recipient has none. */
	organiserZone?: string | null
}

function isValidZone(zone: string | null | undefined): zone is string {
	if (!zone) {
		return false
	}
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone })
		return true
	} catch {
		return false
	}
}

/** The first zone that Intl accepts, recipient before organiser; undefined when neither is usable. */
export function pickInviteZone(recipientZone?: string | null, organiserZone?: string | null): string | undefined {
	if (isValidZone(recipientZone)) {
		return recipientZone
	}
	if (isValidZone(organiserZone)) {
		return organiserZone
	}
	return undefined
}

function formatInZone(date: Date, zone: string, locale: string, withDate = false): string {
	return new Intl.DateTimeFormat(locale, {
		timeZone: zone,
		...(withDate ? { day: 'numeric', month: 'short', year: 'numeric' } : {}),
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(date)
}

/**
 * "10:00 UTC / 10:00 America/New_York" for a timed meeting, or "10:00 UTC" when no zone is known.
 * A full-day event shows the calendar date only, since a clock time would be meaningless.
 */
export function formatInviteTime(input: InviteTimeInput): string {
	const { start, end, allDay, locale = 'en-GB' } = input
	const zone = pickInviteZone(input.recipientZone, input.organiserZone)

	if (allDay) {
		const day = new Intl.DateTimeFormat(locale, {
			timeZone: 'UTC',
			day: 'numeric',
			month: 'short',
			year: 'numeric',
		}).format(start)
		return day
	}

	const range = (timeZone: string) => {
		const first = formatInZone(start, timeZone, locale, true)
		if (!end || end.getTime() === start.getTime()) return first
		const sameDay = start.toLocaleDateString(locale, { timeZone }) === end.toLocaleDateString(locale, { timeZone })
		return `${first} – ${formatInZone(end, timeZone, locale, !sameDay)}`
	}
	const utcPart = `${range('UTC')} UTC`
	if (!zone || new Intl.DateTimeFormat(locale, { timeZone: zone }).resolvedOptions().timeZone === 'UTC') {
		return utcPart
	}
	return `${utcPart} / ${range(zone)} ${zone}`
}

/** The sentence under the time in the invite, linking the user to set their default zone. */
export function timezoneHint(): { text: string, href: string } {
	return {
		text: 'Set your default time zone',
		href: TZ_SETTINGS_URL,
	}
}

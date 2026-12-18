/**
 * Commons: which calendar a scheduled meeting lands in, now that the Set Up a Meeting dialog has
 * no Calendar dropdown. Plain TypeScript with no imports so nextcloud-apps/projecthub/tests can run it.
 *
 * 1. The room's own group calendar (ProjectHub `talk-calendars` -> `project`), when the user can write
 *    to it. A calendar shared into the user's account is `<uri>_shared_by_<owner>`; the owner's own
 *    copy wins when both exist.
 * 2. Otherwise, silently, upstream's choice: the user's default calendar if it is writable, else the
 *    first writable calendar.
 */

export interface PickableCalendar {
	uri: string
}

export function matchesCalendarUri(uri: string, base: string): boolean {
	return uri === base || uri.startsWith(base + '_shared_by_')
}

export function pickMeetingCalendar<T extends PickableCalendar>(
	writeable: readonly T[],
	projectUri: string | null | undefined,
	defaultUri: string | null | undefined,
): T | null {
	if (projectUri) {
		const project = writeable.find((c) => c.uri === projectUri)
			?? writeable.find((c) => matchesCalendarUri(c.uri, projectUri))
		if (project) {
			return project
		}
	}
	return writeable.find((c) => c.uri === defaultUri) ?? writeable[0] ?? null
}

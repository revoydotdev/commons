<?php

declare(strict_types=1);

/**
 * Commons: recurrence rule for RoomController::scheduleMeeting. Pure (no Nextcloud classes) so
 * nextcloud-apps/projecthub/tests can load and test it on its own. src/utils/calendarLinks.ts
 * rruleFor() mirrors it; tests/fixtures/calendar-links.* pin both to the same answers.
 */

namespace OCA\Talk\Commons;

final class MeetingRecurrence {
	public const INTERVAL_MIN = 1;
	public const INTERVAL_MAX = 99;

	/**
	 * RRULE (no "RRULE:" prefix) for the request, or null when the request is empty ("does not repeat").
	 *
	 * @param ?string $recurrence 'daily'|'weekly'|'biweekly'|'monthly'|'custom'
	 * @param ?int $interval custom only: 1 to 99
	 * @param ?string $unit custom only: 'days'|'weeks'
	 * @param ?int $until Unix timestamp of the last possible occurrence (inclusive)
	 * @throws \InvalidArgumentException for anything else, which the controller turns into a 400
	 */
	public static function rrule(?string $recurrence, ?int $interval = null, ?string $unit = null, ?int $until = null): ?string {
		if ($recurrence === null || $recurrence === '') {
			return null;
		}
		$rule = match ($recurrence) {
			'daily' => 'FREQ=DAILY',
			'weekly' => 'FREQ=WEEKLY',
			'biweekly' => 'FREQ=WEEKLY;INTERVAL=2',
			'monthly' => 'FREQ=MONTHLY',
			'custom' => self::custom($interval, $unit),
			default => throw new \InvalidArgumentException('recurrence'),
		};
		return $until === null ? $rule : $rule . ';UNTIL=' . gmdate('Ymd\THis\Z', $until);
	}

	private static function custom(?int $interval, ?string $unit): string {
		if ($interval === null || $interval < self::INTERVAL_MIN || $interval > self::INTERVAL_MAX) {
			throw new \InvalidArgumentException('interval');
		}
		return match ($unit) {
			'days' => 'FREQ=DAILY;INTERVAL=' . $interval,
			'weeks' => 'FREQ=WEEKLY;INTERVAL=' . $interval,
			default => throw new \InvalidArgumentException('unit'),
		};
	}
}

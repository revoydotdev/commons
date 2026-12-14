<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Meeting;

/**
 * When meeting notices are due. Pure (timestamps only), so tests/php/meeting-reminders-harness.php can
 * load it alone.
 *
 * Kinds:
 *   scheduled  once per meeting, right after it is created (bell only: the calendar invitation is the email)
 *   24h        24 hours before each occurrence
 *   1h         1 hour before each occurrence
 *
 * The job runs every 5 minutes. A reminder is due from its moment until WINDOW later, so a late or
 * skipped run still sends it, and a meeting first seen long after the moment does not send a stale
 * one. A reminder whose moment came before the meeting was scheduled is never sent: someone who
 * books a call 3 hours out gets "scheduled" and the 1-hour reminder, not a "tomorrow" one.
 */
final class ReminderSchedule {
    public const KIND_SCHEDULED = 'scheduled';
    public const KIND_24H = '24h';
    public const KIND_1H = '1h';

    /** Seconds before an occurrence for each reminder kind. */
    public const LEAD = [self::KIND_24H => 86400, self::KIND_1H => 3600];

    public const WINDOW = 1800;

    /** How far ahead occurrences must be expanded to find every due reminder. */
    public const HORIZON = 86400 + 600;

    /** A "scheduled" notice older than this is not sent (e.g. a meeting first seen after an outage). */
    public const SCHEDULED_MAX_AGE = 86400;

    /**
     * Reminders due now for one occurrence.
     *
     * @return list<string> kinds
     */
    public static function dueFor(int $occurrenceStart, int $now, int $scheduledAt): array {
        $due = [];
        foreach (self::LEAD as $kind => $lead) {
            $moment = $occurrenceStart - $lead;
            if ($now >= $moment && $now < $moment + self::WINDOW && $scheduledAt <= $moment && $now < $occurrenceStart) {
                $due[] = $kind;
            }
        }
        return $due;
    }

    /** Whether the one-off "scheduled" notice is still worth sending. */
    public static function scheduledDue(int $now, int $scheduledAt, ?int $nextOccurrence): bool {
        return $nextOccurrence !== null && $nextOccurrence > $now && $now - $scheduledAt <= self::SCHEDULED_MAX_AGE;
    }

    /** Short phrase for the notice: "starts in 1 hour", "is tomorrow", "was scheduled". */
    public static function phrase(string $kind): string {
        return match ($kind) {
            self::KIND_24H => 'is tomorrow',
            self::KIND_1H => 'starts in 1 hour',
            default => 'was scheduled',
        };
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Listeners;

use OCA\ProjectHub\Meeting\MeetingReminderService;
use OCP\Calendar\Events\CalendarObjectCreatedEvent;
use OCP\Calendar\Events\CalendarObjectUpdatedEvent;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use Psr\Log\LoggerInterface;

/**
 * Starts tracking a Talk meeting when its organizer's copy is created or changed (see
 * MeetingReminderService). Deletions need no listener: the reminder job drops a meeting whose
 * calendar object is gone. Never lets a failure reach the calendar write.
 *
 * @template-implements IEventListener<Event>
 */
class MeetingCalendarListener implements IEventListener {
    public function __construct(
        private MeetingReminderService $meetings,
        private LoggerInterface $logger,
    ) {
    }

    public function handle(Event $event): void {
        if (!$event instanceof CalendarObjectCreatedEvent && !$event instanceof CalendarObjectUpdatedEvent) {
            return;
        }
        try {
            $this->meetings->track($event->getCalendarId(), $event->getCalendarData(), $event->getObjectData());
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: could not track meeting: ' . $e->getMessage(), ['exception' => $e]);
        }
    }
}

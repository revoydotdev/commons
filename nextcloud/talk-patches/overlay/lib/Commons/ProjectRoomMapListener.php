<?php

declare(strict_types=1);

/**
 * Commons: drops the cached "which rooms are project rooms" map when a group attendee is
 * added or removed, or a room is deleted.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Events\AttendeeRemovedEvent;
use OCA\Talk\Events\AttendeesAddedEvent;
use OCA\Talk\Events\AttendeesRemovedEvent;
use OCA\Talk\Events\RoomDeletedEvent;
use OCA\Talk\Model\Attendee;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;

/**
 * @template-implements IEventListener<Event>
 */
class ProjectRoomMapListener implements IEventListener {
	public function handle(Event $event): void {
		if ($event instanceof RoomDeletedEvent) {
			ProjectTierResolver::invalidateRoomMap();
			return;
		}
		$attendees = [];
		if ($event instanceof AttendeesAddedEvent || $event instanceof AttendeesRemovedEvent) {
			$attendees = $event->getAttendees();
		} elseif ($event instanceof AttendeeRemovedEvent) {
			$attendees = [$event->getAttendee()];
		}
		foreach ($attendees as $attendee) {
			if ($attendee->getActorType() === Attendee::ACTOR_GROUPS) {
				ProjectTierResolver::invalidateRoomMap();
				return;
			}
		}
	}
}

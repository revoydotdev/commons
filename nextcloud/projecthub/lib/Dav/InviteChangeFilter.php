<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Dav;

use OCA\DAV\CalDAV\TipBroker;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;

/**
 * Decides which attendees of an organizer's edit need no new invitation email.
 *
 * Nextcloud 34's TipBroker::generateMessage() marks every REQUEST as a significant change, so any
 * save of an event re-mails every attendee (hit 2026-12-09: adding guests to a Podcast Working Group
 * meeting re-sent it to all eleven). Sabre's own Broker only did that when a material field changed.
 * This restores that rule: an attendee who was already on the event, for the same occurrences, is
 * skipped unless one of TipBroker::$significantChangeProperties changed (time, recurrence, status,
 * title, description, location) or the client forced a send (SCHEDULE-FORCE-SEND=REQUEST).
 * New attendees and removed attendees (CANCEL) are never affected.
 *
 * Extends TipBroker only to reach parseEventInfo() and its significant-change hash, so the
 * definition of "material" is always Nextcloud's own list.
 */
class InviteChangeFilter extends TipBroker {
    /**
     * @return array<string, true> lowercased attendee address => skip the email
     */
    public function unchangedAttendees(?VCalendar $old, VCalendar $new): array {
        if ($old === null) {
            return [];
        }
        $oldInfo = $this->parseEventInfo($old);
        $newInfo = $this->parseEventInfo($new);
        if (($oldInfo['uid'] ?? null) === null || $oldInfo['uid'] !== ($newInfo['uid'] ?? null)) {
            return [];
        }
        if ($oldInfo['significantChangeHash'] !== $newInfo['significantChangeHash']) {
            return [];
        }

        $oldAttendees = [];
        foreach ($oldInfo['attendees'] as $href => $attendee) {
            $oldAttendees[strtolower((string)$href)] = $attendee;
        }

        $skip = [];
        foreach ($newInfo['attendees'] as $href => $attendee) {
            $key = strtolower((string)$href);
            if (!isset($oldAttendees[$key])) {
                continue;
            }
            if (strtoupper((string)($attendee['forceSend'] ?? '')) === 'REQUEST') {
                continue;
            }
            $was = array_keys($oldAttendees[$key]['instances'] ?? []);
            $now = array_keys($attendee['instances'] ?? []);
            sort($was);
            sort($now);
            if ($was !== $now) {
                continue;
            }
            $skip[$key] = true;
        }
        return $skip;
    }

    /**
     * Raises SEQUENCE on every component whose material fields changed when the client did not.
     *
     * IMipPlugin only emails an update if EventComparisonService sees SEQUENCE or LAST-MODIFIED
     * differ from the stored copy. Otherwise it logs "comparison did not detect any updated VEvents"
     * and drops the mail. On 2026-12-09 the Nextcloud Calendar web client moved a meeting's end time
     * without touching either, so none of the eleven guests was told. RFC 5546 makes the organizer
     * responsible for raising SEQUENCE on such a change, and attendee clients ignore an update that
     * does not raise it.
     *
     * @return bool whether $new was modified
     */
    public function bumpSequences(?VCalendar $old, VCalendar $new): bool {
        if ($old === null) {
            return false;
        }
        $oldByKey = [];
        foreach ($old->getComponents() as $component) {
            if ($component instanceof VEvent) {
                $oldByKey[$this->instanceKey($component)] = $component;
            }
        }
        $changed = false;
        foreach ($new->getComponents() as $component) {
            if (!$component instanceof VEvent) {
                continue;
            }
            $before = $oldByKey[$this->instanceKey($component)] ?? null;
            if ($before === null || ($component->UID ?? null) === null
                || (string)$component->UID !== (string)($before->UID ?? '')) {
                continue;
            }
            if ($this->materialSignature($component) === $this->materialSignature($before)) {
                continue;
            }
            $was = isset($before->SEQUENCE) ? (int)$before->SEQUENCE->getValue() : 0;
            $now = isset($component->SEQUENCE) ? (int)$component->SEQUENCE->getValue() : 0;
            if ($now > $was) {
                continue;
            }
            if (isset($component->SEQUENCE)) {
                $component->SEQUENCE->setValue($was + 1);
            } else {
                $component->add('SEQUENCE', $was + 1);
            }
            $changed = true;
        }
        return $changed;
    }

    private function instanceKey(VEvent $event): string {
        return isset($event->{'RECURRENCE-ID'}) ? (string)$event->{'RECURRENCE-ID'}->getValue() : 'master';
    }

    private function materialSignature(VEvent $event): string {
        $parts = [];
        foreach ($this->significantChangeProperties as $name) {
            foreach ($event->select($name) as $property) {
                $tz = isset($property['TZID']) ? (string)$property['TZID'] : '';
                $parts[] = $name . ';' . $tz . ':' . $property->getValue();
            }
        }
        return implode("\n", $parts);
    }
}

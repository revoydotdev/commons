<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Meeting;

use OCA\ProjectHub\Mail\TalkMeeting;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IAppConfig;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Mail\IMailer;
use OCP\Notification\IManager as INotificationManager;
use Psr\Log\LoggerInterface;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Reader;
use Sabre\VObject\Recur\EventIterator;

/**
 * Notices for Talk meetings scheduled with attendees (Talk's "Schedule a meeting", or any calendar
 * event whose location is a call link on this server).
 *
 * Nextcloud strips VALARMs from the copy each invitee receives (dav Schedule\Plugin::
 * scheduleLocalDelivery), so calendar reminders only ever reached the organizer. This keeps its own
 * list of meetings (projecthub_meetings, filled by MeetingCalendarListener from the organizer's
 * copy) and, every 5 minutes (BackgroundJob\MeetingReminders), sends:
 *   - "scheduled": a Nextcloud notification to every invitee (the invitation email already went out);
 *   - 24 h and 1 h before each occurrence: a notification and an email to the organizer and every
 *     invitee who has not declined.
 * The event is re-read on every run, so moving, cancelling or deleting it is followed. Each notice is
 * recorded per recipient before it is sent (projecthub_meeting_sends), so nothing is sent twice.
 * Kill switch: `occ config:app:set projecthub meeting_reminders --value off`.
 */
class MeetingReminderService {
    public const NOTIFY_OBJECT = 'meeting';
    private const MAX_OCCURRENCES = 60;

    public function __construct(
        private IDBConnection $db,
        private IUserManager $users,
        private IConfig $config,
        private IAppConfig $appConfig,
        private IURLGenerator $urlGenerator,
        private IMailer $mailer,
        private INotificationManager $notifications,
        private LoggerInterface $logger,
    ) {
    }

    public function enabled(): bool {
        return $this->appConfig->getValueString('projecthub', 'meeting_reminders', 'on') !== 'off';
    }

    /**
     * Start tracking a calendar object when it is a Talk meeting with attendees in its organizer's
     * own calendar. Attendee copies (same event, someone else's calendar) are ignored.
     *
     * @param array<string, mixed> $calendar oc_calendars row (principaluri)
     * @param array<string, mixed> $object oc_calendarobjects row (uri, calendardata)
     */
    public function track(int $calendarId, array $calendar, array $object): void {
        if (!$this->enabled()) {
            return;
        }
        $uri = (string)($object['uri'] ?? '');
        $data = (string)($object['calendardata'] ?? '');
        $principal = (string)($calendar['principaluri'] ?? '');
        if ($uri === '' || $data === '' || !str_starts_with($principal, 'principals/users/')) {
            return;
        }
        $vcal = $this->parse($data);
        $event = $vcal === null ? null : $this->master($vcal);
        if ($event === null || !isset($event->ORGANIZER, $event->ATTENDEE)) {
            return;
        }
        $token = $this->roomToken($event);
        if ($token === null) {
            return;
        }
        $owner = $this->users->get(substr($principal, strlen('principals/users/')));
        $organizer = strtolower(preg_replace('/^mailto:/i', '', (string)$event->ORGANIZER) ?? '');
        if ($owner === null || $organizer === '' || strtolower((string)$owner->getEMailAddress()) !== $organizer) {
            return;
        }

        $qb = $this->db->getQueryBuilder();
        $qb->select('id')->from('projecthub_meetings')
            ->where($qb->expr()->eq('calendar_id', $qb->createNamedParameter($calendarId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('object_uri', $qb->createNamedParameter($uri)));
        $existing = $qb->executeQuery()->fetchOne();
        if ($existing !== false) {
            $qb = $this->db->getQueryBuilder();
            $qb->update('projecthub_meetings')->set('room_token', $qb->createNamedParameter($token))
                ->where($qb->expr()->eq('id', $qb->createNamedParameter((int)$existing, IQueryBuilder::PARAM_INT)));
            $qb->executeStatement();
            return;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->insert('projecthub_meetings')->values([
            'calendar_id' => $qb->createNamedParameter($calendarId, IQueryBuilder::PARAM_INT),
            'object_uri' => $qb->createNamedParameter($uri),
            'room_token' => $qb->createNamedParameter($token),
            'created_at' => $qb->createNamedParameter(time(), IQueryBuilder::PARAM_INT),
        ]);
        try {
            $qb->executeStatement();
        } catch (\OCP\DB\Exception $e) {
            if ($e->getReason() !== \OCP\DB\Exception::REASON_UNIQUE_CONSTRAINT_VIOLATION) {
                throw $e;
            }
        }
    }

    /** One pass over every tracked meeting. Returns the number of notices sent. */
    public function run(int $now): int {
        if (!$this->enabled()) {
            return 0;
        }
        $sent = 0;
        $qb = $this->db->getQueryBuilder();
        $qb->select('*')->from('projecthub_meetings');
        $rows = $qb->executeQuery()->fetchAll();
        try {
            $objects = $this->objectDataFor($rows);
        } catch (\Throwable $e) {
            // A meeting absent from $objects counts as deleted and is forgotten, so a failed
            // read must stop the run rather than fall through with an empty map.
            $this->logger->warning('projecthub: meeting reminder calendar read failed: ' . $e->getMessage(), ['exception' => $e]);
            return 0;
        }
        foreach ($rows as $row) {
            try {
                $sent += $this->runOne($row, $now, $objects[(int)$row['calendar_id'] . '|' . (string)$row['object_uri']] ?? null);
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: meeting reminder failed for meeting ' . $row['id'] . ': ' . $e->getMessage(), ['exception' => $e]);
            }
        }
        return $sent;
    }

    /**
     * Calendar object data for every meeting, keyed "<calendarid>|<uri>". One query per 500
     * meetings, filtered on both calendar and uri so only the meetings' own events are read.
     * @param list<array<string, mixed>> $meetings
     */
    private function objectDataFor(array $meetings): array {
        $out = [];
        foreach (array_chunk($meetings, 500) as $chunk) {
            $calendarIds = array_values(array_unique(array_map(static fn (array $r): int => (int)$r['calendar_id'], $chunk)));
            $uris = array_values(array_unique(array_map(static fn (array $r): string => (string)$r['object_uri'], $chunk)));
            $qb = $this->db->getQueryBuilder();
            $qb->select('calendarid', 'uri', 'calendardata')->from('calendarobjects')
                ->where($qb->expr()->in('calendarid', $qb->createNamedParameter($calendarIds, IQueryBuilder::PARAM_INT_ARRAY)))
                ->andWhere($qb->expr()->in('uri', $qb->createNamedParameter($uris, IQueryBuilder::PARAM_STR_ARRAY)))
                ->andWhere($qb->expr()->eq('calendartype', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->isNull('deleted_at'));
            $res = $qb->executeQuery();
            foreach ($res->fetchAll() as $r) {
                $out[(int)$r['calendarid'] . '|' . (string)$r['uri']] = $r['calendardata'];
            }
            $res->closeCursor();
        }
        return $out;
    }

    /** @param array<string, mixed> $row */
    private function runOne(array $row, int $now, mixed $data): int {
        $meetingId = (int)$row['id'];
        if (is_resource($data)) {
            $data = stream_get_contents($data);
        }
        $vcal = is_string($data) ? $this->parse($data) : null;
        $master = $vcal === null ? null : $this->master($vcal);
        if ($master === null || strcasecmp((string)($master->STATUS ?? ''), 'CANCELLED') === 0 || $this->roomToken($master) === null) {
            $this->forget($meetingId);
            return 0;
        }

        [$next, $occurrences] = $this->upcoming($vcal, $master, $now);
        if ($next === null) {
            // No occurrence left: a one-off meeting that is over, or a series that has ended.
            $this->forget($meetingId);
            return 0;
        }

        $sent = 0;
        $scheduledAt = (int)$row['created_at'];
        if (ReminderSchedule::scheduledDue($now, $scheduledAt, $next['start'])) {
            $sent += $this->send($meetingId, $next, ReminderSchedule::KIND_SCHEDULED, 0, $master, false);
        }
        foreach ($occurrences as $occ) {
            foreach (ReminderSchedule::dueFor($occ['start'], $now, $scheduledAt) as $kind) {
                $sent += $this->send($meetingId, $occ, $kind, $occ['start'], $master, true);
            }
        }
        return $sent;
    }

    /**
     * The next occurrence (however far off), and every occurrence within the reminder horizon.
     * Both start after now; cancelled occurrences are left out.
     *
     * @return array{0: array{start: int, end: int, event: VEvent}|null, 1: list<array{start: int, end: int, event: VEvent}>}
     */
    private function upcoming(VCalendar $vcal, VEvent $master, int $now): array {
        $until = $now + ReminderSchedule::HORIZON;
        $next = null;
        $soon = [];
        try {
            $it = new EventIterator($vcal, (string)$master->UID);
            $it->fastForward(new \DateTimeImmutable('@' . $now));
        } catch (\Throwable) {
            return [null, []];
        }
        for ($i = 0; $i < self::MAX_OCCURRENCES && $it->valid(); $i++, $it->next()) {
            $start = $it->getDtStart()->getTimestamp();
            $event = $it->getEventObject();
            if ($start <= $now || strcasecmp((string)($event->STATUS ?? ''), 'CANCELLED') === 0) {
                continue;
            }
            $occ = ['start' => $start, 'end' => $it->getDtEnd()->getTimestamp(), 'event' => $event];
            $next ??= $occ;
            if ($start > $until) {
                break;
            }
            $soon[] = $occ;
        }
        return [$next, $soon];
    }

    /**
     * Sends one kind of notice for one occurrence to everyone it is for. Returns the number sent.
     *
     * @param array{start: int, end: int, event: VEvent} $occ
     */
    private function send(int $meetingId, array $occ, string $kind, int $occurrenceKey, VEvent $master, bool $withEmail): int {
        $event = $occ['event'];
        $title = trim((string)($event->SUMMARY ?? $master->SUMMARY ?? '')) ?: 'Meeting';
        $callUrl = $this->callUrl($event) ?? $this->callUrl($master);
        if ($callUrl === null) {
            return 0;
        }
        $join = TalkMeeting::joinLink($callUrl) ?? $callUrl;
        $eventZone = TalkMeeting::validZone($master->DTSTART->getDateTime()->getTimezone()->getName()) ?? 'America/New_York';

        $sent = 0;
        foreach ($this->recipients($event, $kind !== ReminderSchedule::KIND_SCHEDULED) as $email) {
            if (!$this->claim($meetingId, $occurrenceKey, $kind, $email)) {
                continue;
            }
            $uid = $this->uidFor($email);
            $zone = ($uid !== null ? $this->userZone($uid) : null) ?? $eventZone;
            $when = TalkMeeting::whenIn(new \DateTimeImmutable('@' . $occ['start']), new \DateTimeImmutable('@' . $occ['end']), $zone, !$master->DTSTART->hasTime());
            if ($uid !== null) {
                $this->notify($uid, $meetingId, $occurrenceKey, $kind, $title, $when, $join);
            }
            if ($withEmail) {
                $guest = $uid === null && count($this->users->getByEmail($email)) === 0;
                $this->email($email, $kind, $title, $when, $guest ? $callUrl : $join, $guest);
            }
            $sent++;
        }
        return $sent;
    }

    /**
     * Addresses to notify: the organizer and every attendee with an email address, minus anyone who
     * declined. For "scheduled" the organizer is left out (they just scheduled it).
     *
     * @return list<string> lower-case addresses, unique
     */
    private function recipients(VEvent $event, bool $withOrganizer): array {
        $out = [];
        if ($withOrganizer && isset($event->ORGANIZER)) {
            $out[] = (string)$event->ORGANIZER;
        }
        foreach ($event->select('ATTENDEE') as $attendee) {
            if (strcasecmp((string)($attendee['PARTSTAT'] ?? ''), 'DECLINED') === 0) {
                continue;
            }
            $out[] = (string)$attendee;
        }
        $clean = [];
        foreach ($out as $value) {
            $email = strtolower(trim((string)preg_replace('/^mailto:/i', '', $value)));
            if ($email !== '' && $this->mailer->validateMailAddress($email)) {
                $clean[$email] = true;
            }
        }
        if (!$withOrganizer && isset($event->ORGANIZER)) {
            unset($clean[strtolower(trim((string)preg_replace('/^mailto:/i', '', (string)$event->ORGANIZER)))]);
        }
        return array_keys($clean);
    }

    /** Records the notice before sending it; false when it was already recorded. */
    private function claim(int $meetingId, int $occurrence, string $kind, string $email): bool {
        $qb = $this->db->getQueryBuilder();
        $qb->insert('projecthub_meeting_sends')->values([
            'meeting_id' => $qb->createNamedParameter($meetingId, IQueryBuilder::PARAM_INT),
            'occurrence' => $qb->createNamedParameter($occurrence, IQueryBuilder::PARAM_INT),
            'kind' => $qb->createNamedParameter($kind),
            'recipient' => $qb->createNamedParameter(substr($email, 0, 255)),
            'sent_at' => $qb->createNamedParameter(time(), IQueryBuilder::PARAM_INT),
        ]);
        try {
            $qb->executeStatement();
            return true;
        } catch (\OCP\DB\Exception $e) {
            if ($e->getReason() === \OCP\DB\Exception::REASON_UNIQUE_CONSTRAINT_VIOLATION) {
                return false;
            }
            throw $e;
        }
    }

    private function notify(string $uid, int $meetingId, int $occurrence, string $kind, string $title, string $when, string $join): void {
        try {
            $n = $this->notifications->createNotification();
            $n->setApp('projecthub')
                ->setUser($uid)
                ->setDateTime(new \DateTime())
                ->setObject(self::NOTIFY_OBJECT, $meetingId . ':' . $occurrence . ':' . $kind)
                ->setSubject('meeting_' . $kind, ['title' => $title, 'when' => $when, 'join' => $join]);
            $this->notifications->notify($n);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: meeting notification failed: ' . $e->getMessage(), ['exception' => $e]);
        }
    }

    private function email(string $to, string $kind, string $title, string $when, string $join, bool $guest = false): void {
        try {
            $subject = 'Reminder: ' . $title . ' ' . ReminderSchedule::phrase($kind);
            $template = $this->mailer->createEMailTemplate('projecthub.meetingReminder', ['kind' => $kind, 'title' => $title]);
            $template->setSubject($subject);
            $template->addHeader();
            $template->addHeading($title . ' ' . ReminderSchedule::phrase($kind));
            $template->addBodyText(htmlspecialchars('Time: ' . $when), 'Time: ' . $when);
            if ($guest) {
                // No account on this server: the bare call link, where Talk lets them in as a guest.
                $template->addBodyButton('Join as guest', $join, 'Join as guest');
                $template->addBodyText(htmlspecialchars('Enter your name when asked, then press "Join call".'));
            } else {
                $template->addBodyButton('Join meeting', $join, 'Join meeting');
                $template->addBodyText(
                    htmlspecialchars('The link opens the group\'s Talk chat; press "Join call" there. If you are not logged in, you will be asked to log in to the Commons portal first and then taken straight to the call.'),
                );
            }
            $template->addFooter();
            $message = $this->mailer->createMessage();
            $message->setTo([$to]);
            $message->useTemplate($template);
            $this->mailer->send($message);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: meeting reminder email failed: ' . $e->getMessage(), ['exception' => $e]);
        }
    }

    private function uidFor(string $email): ?string {
        $matches = $this->users->getByEmail($email);
        return count($matches) === 1 ? $matches[0]->getUID() : null;
    }

    private function userZone(string $uid): ?string {
        return TalkMeeting::validZone($this->config->getUserValue($uid, 'calendar', 'timezone', ''))
            ?? TalkMeeting::validZone($this->config->getUserValue($uid, 'core', 'timezone', ''));
    }

    private function forget(int $meetingId): void {
        foreach (['projecthub_meeting_sends' => 'meeting_id', 'projecthub_meetings' => 'id'] as $table => $column) {
            $qb = $this->db->getQueryBuilder();
            $qb->delete($table)->where($qb->expr()->eq($column, $qb->createNamedParameter($meetingId, IQueryBuilder::PARAM_INT)));
            $qb->executeStatement();
        }
    }

    private function parse(string $data): ?VCalendar {
        try {
            $vcal = Reader::read($data);
            return $vcal instanceof VCalendar ? $vcal : null;
        } catch (\Throwable) {
            return null;
        }
    }

    private function master(VCalendar $vcal): ?VEvent {
        $first = null;
        foreach ($vcal->select('VEVENT') as $vevent) {
            $first ??= $vevent;
            if (!isset($vevent->{'RECURRENCE-ID'})) {
                return isset($vevent->DTSTART) ? $vevent : null;
            }
        }
        return $first instanceof VEvent && isset($first->DTSTART) ? $first : null;
    }

    private function callUrl(VEvent $event): ?string {
        $host = (string)parse_url($this->urlGenerator->getAbsoluteURL('/'), PHP_URL_HOST);
        return TalkMeeting::joinUrl(isset($event->LOCATION) ? (string)$event->LOCATION : null, $host)
            ?? TalkMeeting::joinUrl(isset($event->URL) ? (string)$event->URL : null, $host);
    }

    private function roomToken(VEvent $event): ?string {
        return TalkMeeting::roomToken($this->callUrl($event));
    }
}

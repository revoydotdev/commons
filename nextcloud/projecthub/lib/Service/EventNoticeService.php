<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCA\ProjectHub\Mail\CalendarLinks;
use OCA\ProjectHub\Mail\TalkMeeting;
use OCP\IConfig;
use OCP\IGroupManager;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Mail\IMailer;
use Psr\Log\LoggerInterface;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Reader;

/**
 * "Email people" for an event added on a project's Calendar tab (1.39.0; picker reworked 1.40.0).
 *
 * A plain notice, not a calendar invitation: no ATTENDEE is written, so nobody gets an iMIP
 * invite or an RSVP. The email carries the event and an "Add to My Calendar" .ics attachment, and
 * no link back to Nextcloud.
 *
 * The picker starts from the group's chairs and active members. Chairs, active members and global
 * admins can also search every account (by name, or by a complete email address) and add anyone;
 * observers can only email the group's own members. The server applies those rules again on send.
 *
 * The email is built from the event as stored in the group calendar, never from text the browser
 * sends, so the sender can only announce an event that is really there. Only someone who can write
 * to that calendar can send. The picker only ever sees uids and display names, never an address.
 *
 * Invitees on an existing event (1.42.0) are real ATTENDEEs instead: addresses() hands the browser
 * the addresses of exactly the people it is about to write into the event, under the same rule.
 */
class EventNoticeService {
    public const MAX_RECIPIENTS = 500;

    public function __construct(
        private ProjectDataService $data,
        private MembersService $members,
        private IUserManager $users,
        private IConfig $config,
        private IGroupManager $groups,
        private IMailer $mailer,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * What the picker starts from: the "Add all active members" set (chairs and active members,
     * without the caller) and whether the caller may search beyond the group.
     *
     * @param array<string, mixed> $c collective row
     * @return array{defaults:list<array{uid:string, displayName:string}>, canSearch:bool}
     */
    public function recipients(string $uid, array $c): array {
        $group = $this->members->groupFor((int)$c['id']);
        $defaults = array_values(array_filter(
            $this->members->chairsAndActive($group),
            static fn (array $m) => strcasecmp($m['uid'], $uid) !== 0,
        ));
        return ['defaults' => $defaults, 'canSearch' => $this->canSearch($uid, $group)];
    }

    /**
     * People to add. Chairs, active members and admins search every account by name, user id or a
     * whole email address. Anyone else who can edit the project calendar may look an account up by
     * its whole email address only (1.42.0: to invite someone whose address they already know).
     * A row found by a whole email address carries that address (the caller typed it), so the
     * browser can invite that person by address; name matches never carry one.
     *
     * @param array<string, mixed> $c collective row
     * @return list<array{uid:string, displayName:string, email?:string}>
     * @throws EventNoticeException
     */
    public function search(string $uid, array $c, string $q): array {
        $byEmail = EventInvitePolicy::isEmail($q);
        // 1.42.1: anyone who can edit the group calendar may search by any part of a name, user id or
        // address (chairs, active members and admins could already search by name).
        if (!$this->canSearch($uid, $this->members->groupFor((int)$c['id']))) {
            $this->requireEditableCalendar($uid, $c);
        }
        $rows = [];
        foreach ($this->members->searchPeople($q) as $m) {
            if (strcasecmp($m['uid'], $uid) === 0) {
                continue;
            }
            if ($byEmail) {
                $user = $this->users->get($m['uid']);
                $email = $user instanceof IUser ? trim((string)$user->getEMailAddress()) : '';
                if (!ExactContactPolicy::sameAddress($email, $q)) {
                    continue;
                }
                $m['email'] = $email;
            }
            $rows[] = $m;
        }
        return $rows;
    }

    /** @param array<string, mixed> $c collective row @throws EventNoticeException */
    private function requireEditableCalendar(string $actor, array $c): void {
        $calendar = $this->data->findCalendar($actor, $c);
        if ($calendar === null) {
            throw new EventNoticeException('no project calendar', 404);
        }
        $perms = $calendar->getPermissions();
        if (($perms & \OCP\Constants::PERMISSION_UPDATE) === 0 || ($perms & \OCP\Constants::PERMISSION_CREATE) === 0) {
            throw new EventNoticeException('calendar is read-only for you', 403);
        }
    }

    private function canSearch(string $uid, ?string $group): bool {
        return in_array($this->members->tierFor($uid, $group), [
            WorkingGroupRolePolicy::TIER_ADMIN,
            WorkingGroupRolePolicy::TIER_CHAIR,
            WorkingGroupRolePolicy::TIER_ACTIVE,
        ], true);
    }

    /**
     * @param array<string, mixed> $c collective row
     * @param list<string> $uids
     * @return array{sent:int, skipped:int}
     * @throws EventNoticeException
     */
    public function send(string $actor, array $c, string $eventUid, array $uids): array {
        if (!preg_match('/^[A-Za-z0-9@._-]{1,200}$/', $eventUid)) {
            throw new EventNoticeException('bad event id', 400);
        }
        $calendar = $this->data->findCalendar($actor, $c);
        if ($calendar === null) {
            throw new EventNoticeException('no project calendar', 404);
        }
        $perms = $calendar->getPermissions();
        if (($perms & \OCP\Constants::PERMISSION_CREATE) === 0) {
            throw new EventNoticeException('calendar is read-only for you', 403);
        }
        $event = $this->readEvent((int)$calendar->getKey(), $eventUid);
        if ($event === null) {
            throw new EventNoticeException('event not found', 404);
        }

        if (count($uids) > self::MAX_RECIPIENTS) {
            throw new EventNoticeException('too many recipients', 400);
        }
        $targets = [];
        foreach ($this->allowedUsers($actor, $c, $uids) as $user) {
            $targets[$user->getUID()] = true;
        }

        $actorUser = $this->users->get($actor);
        $actorName = $actorUser instanceof IUser ? ($actorUser->getDisplayName() ?: $actor) : $actor;
        $groupName = (string)$c['name'];
        $ics = $this->icsFor($event);

        $sent = 0;
        $skipped = 0;
        foreach (array_keys($targets) as $uid) {
            $user = $this->users->get($uid);
            $email = $user instanceof IUser ? $user->getEMailAddress() : null;
            if ($email === null || $email === '' || !$this->mailer->validateMailAddress($email)) {
                $skipped++;
                continue;
            }
            if ($this->email($email, $this->when($event, $this->userZone($uid)), $event, $actorName, $groupName, $ics)) {
                $sent++;
            } else {
                $skipped++;
            }
        }
        return ['sent' => $sent, 'skipped' => $skipped];
    }

    /**
     * Addresses for adding invitees (ATTENDEE lines) to an existing event (1.42.0): for each
     * requested uid the caller may invite (same rule as send), its display name and email; for each
     * requested whole email address that is an enabled account's address, that account (the caller
     * already knows the address, so no tier rule applies); plus the caller's own address, which the
     * browser writes as ORGANIZER when the event has none. Only someone who can edit the project
     * calendar may ask, and only the uids and addresses asked for are looked up.
     *
     * @param array<string, mixed> $c collective row
     * @return array{me:array{uid:string, displayName:string, email:?string}, people:list<array{uid:string, displayName:string, email:string}>, unresolved:list<string>}
     * @throws EventNoticeException
     */
    public function addresses(string $actor, array $c, mixed $uids, mixed $emails = []): array {
        $requested = EventInvitePolicy::requestedUids($uids);
        $requestedEmails = EventInvitePolicy::requestedEmails($emails, count($requested));
        $this->requireEditableCalendar($actor, $c);

        $resolved = [];
        // The caller can edit the calendar (checked above), so they may invite anyone they found (1.42.1).
        foreach ($this->allowedUsers($actor, $c, $requested, true) as $key => $user) {
            $resolved[$key] = [
                'uid' => $user->getUID(),
                'displayName' => $user->getDisplayName() ?: $user->getUID(),
                'email' => $this->validAddress($user),
            ];
        }
        $resolvedEmails = [];
        foreach ($requestedEmails as $email) {
            foreach ($this->users->getByEmail($email) as $user) {
                if ($user instanceof IUser && $user->isEnabled() && strcasecmp($user->getUID(), $actor) !== 0
                    && ExactContactPolicy::sameAddress($user->getEMailAddress(), $email)) {
                    $resolvedEmails[mb_strtolower($email)] = [
                        'uid' => $user->getUID(),
                        'displayName' => $user->getDisplayName() ?: $user->getUID(),
                        'email' => $this->validAddress($user),
                    ];
                    break;
                }
            }
        }
        $byUid = EventInvitePolicy::shape($requested, $resolved);
        $byEmail = EventInvitePolicy::shape($requestedEmails, $resolvedEmails);
        $me = $this->users->get($actor);
        return [
            'me' => [
                'uid' => $actor,
                'displayName' => $me instanceof IUser ? ($me->getDisplayName() ?: $actor) : $actor,
                'email' => $me instanceof IUser ? $this->validAddress($me) : null,
            ],
            'people' => [...$byUid['people'], ...$byEmail['people']],
            'unresolved' => [...$byUid['unresolved'], ...$byEmail['unresolved']],
        ];
    }

    /**
     * The accounts among $uids the actor may email or invite (EventInvitePolicy::mayInvite), keyed by
     * the lower-cased uid as requested.
     *
     * @param array<string, mixed> $c collective row
     * @param list<mixed> $uids
     * @return array<string, IUser>
     */
    private function allowedUsers(string $actor, array $c, array $uids, bool $calendarEditor = false): array {
        $group = $this->members->groupFor((int)$c['id']);
        $projectGroup = $group === null ? null : $this->groups->get($group);
        $anyone = $calendarEditor || $this->canSearch($actor, $group);
        $offered = null; // the picker's chairs and active members; looked up only when needed
        $out = [];
        foreach ($uids as $u) {
            $user = is_string($u) && $u !== '' ? $this->users->get($u) : null;
            if (!$user instanceof IUser) {
                continue;
            }
            $inGroup = $projectGroup !== null && $projectGroup->inGroup($user);
            if (!$anyone && !$inGroup && $offered === null) {
                $offered = array_map(static fn (array $m) => mb_strtolower($m['uid']), $this->members->chairsAndActive($group));
            }
            $isOffered = $offered !== null && in_array(mb_strtolower($user->getUID()), $offered, true);
            if (EventInvitePolicy::mayInvite($anyone, $user->isEnabled(), strcasecmp($user->getUID(), $actor) === 0, $inGroup, $isOffered)) {
                $out[mb_strtolower((string)$u)] = $user;
            }
        }
        return $out;
    }

    private function validAddress(IUser $user): ?string {
        $email = trim((string)$user->getEMailAddress());
        return $email !== '' && $this->mailer->validateMailAddress($email) ? $email : null;
    }

    private function readEvent(int $calendarId, string $eventUid): ?VEvent {
        $object = \OCP\Server::get(\OCA\DAV\CalDAV\CalDavBackend::class)->getCalendarObject($calendarId, $eventUid . '.ics');
        $data = is_array($object) ? (string)($object['calendardata'] ?? '') : '';
        if ($data === '') {
            return null;
        }
        try {
            $vcal = Reader::read($data);
        } catch (\Throwable) {
            return null;
        }
        if (!$vcal instanceof VCalendar) {
            return null;
        }
        foreach ($vcal->select('VEVENT') as $vevent) {
            if ($vevent instanceof VEvent && isset($vevent->DTSTART) && !isset($vevent->{'RECURRENCE-ID'})) {
                return $vevent;
            }
        }
        return null;
    }

    /** "Tue, Dec 8, 2026, 9:00 - 10:00 AM EST (America/New_York)", or the day(s) for all-day events. */
    private function when(VEvent $event, ?string $zone): string {
        $allDay = !$event->DTSTART->hasTime();
        $start = \DateTimeImmutable::createFromInterface($event->DTSTART->getDateTime());
        $end = isset($event->DTEND)
            ? \DateTimeImmutable::createFromInterface($event->DTEND->getDateTime())
            : ($allDay ? $start->modify('+1 day') : $start->modify('+1 hour'));
        if ($allDay) {
            $last = $end > $start ? $end->modify('-1 day') : $start;
            return $last->format('Y-m-d') === $start->format('Y-m-d')
                ? $start->format('D, M j, Y') . ' (all day)'
                : $start->format('D, M j, Y') . ' - ' . $last->format('D, M j, Y') . ' (all day)';
        }
        $zone ??= TalkMeeting::validZone($start->getTimezone()->getName()) ?? 'America/New_York';
        return TalkMeeting::whenIn($start, $end, $zone);
    }

    /**
     * The "Add to My Calendar" attachment: a stand-alone PUBLISH calendar for the event, built with
     * the same CalendarLinks::ics as Talk invitations (no organizer, no attendees, no Nextcloud URL).
     */
    private function icsFor(VEvent $event): string {
        $allDay = !$event->DTSTART->hasTime();
        $start = \DateTimeImmutable::createFromInterface($event->DTSTART->getDateTime());
        $end = isset($event->DTEND) ? \DateTimeImmutable::createFromInterface($event->DTEND->getDateTime()) : null;
        if ($allDay) {
            // CalendarLinks reads all-day dates from the UTC fields.
            $start = new \DateTimeImmutable($start->format('Y-m-d'), new \DateTimeZone('UTC'));
            $end = $end === null ? null : new \DateTimeImmutable($end->format('Y-m-d'), new \DateTimeZone('UTC'));
        }
        return CalendarLinks::ics([
            'title' => trim((string)($event->SUMMARY ?? '')) ?: 'Event',
            'start' => $start,
            'end' => $end,
            'allDay' => $allDay,
            'description' => trim((string)($event->DESCRIPTION ?? '')),
            'location' => trim((string)($event->LOCATION ?? '')),
            'url' => '',
            'rrule' => isset($event->RRULE) ? (string)$event->RRULE : '',
            'timezone' => $allDay ? '' : (TalkMeeting::validZone($event->DTSTART->getDateTime()->getTimezone()->getName()) ?? ''),
            'uid' => isset($event->UID) ? (string)$event->UID : '',
        ]);
    }

    private function email(string $to, string $when, VEvent $event, string $actorName, string $groupName, string $ics): bool {
        $title = trim((string)($event->SUMMARY ?? '')) ?: 'Event';
        $location = trim((string)($event->LOCATION ?? ''));
        $description = trim((string)($event->DESCRIPTION ?? ''));
        if (mb_strlen($description) > 1500) {
            $description = mb_substr($description, 0, 1499) . "\u{2026}";
        }
        $repeats = isset($event->RRULE) ? CalendarLinks::describeRrule((string)$event->RRULE) : null;
        try {
            $template = $this->mailer->createEMailTemplate('projecthub.eventNotice', ['title' => $title]);
            $template->setSubject('New event in ' . $groupName . ': ' . $title);
            $template->addHeader();
            $template->addHeading($title);
            $intro = $actorName . ' added this event to the ' . $groupName . ' calendar.';
            $template->addBodyText(htmlspecialchars($intro), $intro);
            $lines = ['When: ' . $when];
            if ($repeats !== null) {
                $lines[] = 'Repeats: ' . $repeats;
            }
            if ($location !== '') {
                $lines[] = 'Where: ' . $location;
            }
            $template->addBodyText(implode('<br>', array_map('htmlspecialchars', $lines)), implode(PHP_EOL, $lines));
            if ($description !== '') {
                $template->addBodyText(nl2br(htmlspecialchars($description)), $description);
            }
            $hint = 'Add to My Calendar: open the attached event.ics file.';
            $template->addBodyText('<strong>' . htmlspecialchars($hint) . '</strong>', $hint);
            $template->addFooter();
            $message = $this->mailer->createMessage();
            $message->setTo([$to]);
            $message->useTemplate($template);
            $message->attach($this->mailer->createAttachment($ics, 'event.ics', 'text/calendar; charset=utf-8; method=PUBLISH'));
            $this->mailer->send($message);
            return true;
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: event notice email failed: ' . $e->getMessage(), ['exception' => $e]);
            return false;
        }
    }

    private function userZone(string $uid): ?string {
        return TalkMeeting::validZone($this->config->getUserValue($uid, 'calendar', 'timezone', ''))
            ?? TalkMeeting::validZone($this->config->getUserValue($uid, 'core', 'timezone', ''));
    }
}

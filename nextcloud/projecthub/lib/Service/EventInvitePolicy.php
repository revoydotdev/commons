<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Invitees on an existing Calendar-tab event (1.42.0). Pure: no Nextcloud classes, so
 * tests/php/event-invite-harness.php runs it without a server.
 *
 * The browser writes ATTENDEE lines itself (CalDAV PUT) and Nextcloud's scheduling plugin then
 * sends the iTIP invitations. To write `mailto:` it needs the invitees' addresses, which ProjectHub
 * otherwise never hands out (member emails are hidden on profiles). EventNoticeService::addresses
 * resolves them for exactly the uids asked for, and only for people the caller may invite: the
 * same rule as "Email people" (EventNoticeService::send), decided here.
 */
final class EventInvitePolicy {

    /** Most uids resolved in one request; one Save adds at most this many people. */
    public const MAX_UIDS = 50;

    /** Nextcloud's user id alphabet (IUserManager::createUser), 64 characters at most. */
    private const UID_PATTERN = "/^[a-zA-Z0-9 _.@\\-']{1,64}$/";

    /**
     * The requested uids, trimmed and de-duplicated (case-insensitively, first spelling kept).
     *
     * @return list<string>
     * @throws EventNoticeException 400 for anything that is not a list of up to MAX_UIDS user ids
     */
    public static function requestedUids(mixed $uids): array {
        if (!is_array($uids) || !array_is_list($uids)) {
            throw new EventNoticeException('uids must be a list', 400);
        }
        $out = [];
        foreach ($uids as $u) {
            if (!is_string($u) || preg_match(self::UID_PATTERN, $u) !== 1) {
                throw new EventNoticeException('bad user id', 400);
            }
            $out[mb_strtolower($u)] ??= $u;
        }
        if (count($out) > self::MAX_UIDS) {
            throw new EventNoticeException('too many people at once', 400);
        }
        return array_values($out);
    }

    /**
     * Whole email addresses to resolve (people found by typing their address), trimmed and
     * de-duplicated ignoring case. Together with the uids, at most MAX_UIDS.
     *
     * @return list<string>
     * @throws EventNoticeException 400 for anything that is not a list of whole addresses
     */
    public static function requestedEmails(mixed $emails, int $uidCount = 0): array {
        if (!is_array($emails) || !array_is_list($emails)) {
            throw new EventNoticeException('emails must be a list', 400);
        }
        $out = [];
        foreach ($emails as $e) {
            if (!is_string($e) || !self::isEmail($e)) {
                throw new EventNoticeException('bad email address', 400);
            }
            $out[mb_strtolower(trim($e))] ??= trim($e);
        }
        if (count($out) + $uidCount > self::MAX_UIDS) {
            throw new EventNoticeException('too many people at once', 400);
        }
        return array_values($out);
    }

    /** A whole email address (what "type the full address" search and lookups accept). */
    public static function isEmail(string $q): bool {
        $q = trim($q);
        return $q !== '' && strlen($q) <= 254 && filter_var($q, FILTER_VALIDATE_EMAIL) !== false;
    }

    /**
     * Whether the actor may email or invite this account. Never themselves, never a disabled
     * account. Chairs, active members and admins ($anyone, the people who may search) may pick
     * anyone; everyone else only members of the project group and the people the picker offers
     * them (its chairs and active members, which include the global admins).
     */
    public static function mayInvite(bool $anyone, bool $enabled, bool $isActor, bool $inProjectGroup, bool $offered): bool {
        if (!$enabled || $isActor) {
            return false;
        }
        return $anyone || $inProjectGroup || $offered;
    }

    /**
     * The response for EventNoticeService::addresses: one row per requested uid that resolved to an
     * allowed account with a valid address, in request order; every other requested uid is listed
     * as unresolved, with no reason given (so the answer does not reveal which accounts exist).
     *
     * @param list<string> $requested from requestedUids()
     * @param array<string, array{uid:string, displayName:string, email:?string}> $resolved allowed
     *        accounts keyed by the lower-cased requested uid; email null when missing or invalid
     * @return array{people:list<array{uid:string, displayName:string, email:string}>, unresolved:list<string>}
     */
    public static function shape(array $requested, array $resolved): array {
        $people = [];
        $unresolved = [];
        foreach ($requested as $uid) {
            $row = $resolved[mb_strtolower($uid)] ?? null;
            $email = is_array($row) ? trim((string)($row['email'] ?? '')) : '';
            if ($email === '' || preg_match('/[\s"<>]/', $email) === 1) {
                $unresolved[] = $uid;
                continue;
            }
            $people[] = ['uid' => (string)$row['uid'], 'displayName' => (string)$row['displayName'], 'email' => $email];
        }
        return ['people' => $people, 'unresolved' => $unresolved];
    }
}

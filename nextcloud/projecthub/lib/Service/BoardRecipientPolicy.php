<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Who gets a Message Board post or comment by email right away (spec
 * project-notifications §2.3, §5.2, §5.6; WP 2-A). Pure: no Nextcloud classes,
 * so tests/php/board-recipients-harness.php runs it without a server.
 *
 * BoardEventFeed gathers the facts for each candidate (group memberships,
 * circle membership, effective email level) and this class decides. A
 * candidate is emailed only when every gate passes, in this order:
 *
 *   not the author; the project is not archived; a current member (see
 *   isMember: private projects admit only people in the post's own project
 *   groups); enabled; has an address; group email not globally off; project
 *   level not off; then one positive reason: level immediate, a personal
 *   comment (on their post or a post they commented on) with "right away"
 *   on, picked by the author for this post, or "everyone" chosen by a chair
 *   or admin for this post.
 */
final class BoardRecipientPolicy {

    public const KIND_POST = 'board_post';
    public const KIND_COMMENT = 'board_comment';

    public const REASON_LEVEL = 'level';
    public const REASON_PERSONAL = 'personal';
    public const REASON_PICKED = 'picked';
    public const REASON_EVERYONE = 'everyone';

    /** Stored in oc_projecthub_post_notify.uid for "Everyone in {Group}". Nextcloud uids cannot contain '*'. */
    public const EVERYONE = '*';

    /** Stored beside the picks for "Specific members only": nobody else is emailed now, whatever their level. */
    public const ONLY = '!';

    /** New-post audiences (2026-12-02): every active member of the group, or just the people picked. */
    public const AUDIENCE_ACTIVE = 'active';
    public const AUDIENCE_SPECIFIC = 'specific';

    public const LEVEL_MENTIONS = 'mentions';

    public const FEED_DEFAULT_LIMIT = 200;
    public const FEED_MAX_LIMIT = 500;

    public const MODE_OFF = 'off';
    public const MODE_PILOT = 'pilot';
    public const MODE_ON = 'on';

    /** "board_post:12" | "board_comment:34" -> [kind, id]; null for anything else. */
    public static function parseEventKey(mixed $key): ?array {
        if (!is_string($key) || preg_match('/^(board_post|board_comment):([1-9]\d{0,18})$/', $key, $m) !== 1) {
            return null;
        }
        return [$m[1], (int)$m[2]];
    }

    public static function eventKey(string $kind, int $id): string {
        return $kind . ':' . $id;
    }

    /** null (start from now), or a non-negative int cursor; false when invalid. */
    public static function cursor(mixed $v): int|null|false {
        if ($v === null) {
            return null;
        }
        return is_int($v) && $v >= 0 ? $v : false;
    }

    public static function feedLimit(mixed $v): int|false {
        if ($v === null) {
            return self::FEED_DEFAULT_LIMIT;
        }
        return is_int($v) && $v >= 1 && $v <= self::FEED_MAX_LIMIT ? $v : false;
    }

    /**
     * Membership for this purpose. Everyone must be in the collective's circle
     * (checked by the caller against the user's own Collectives list). On top
     * of that they read the post through one of its project groups, or they
     * are a global admin (org-admins / instance admin). In a private
     * project the admin route does not count: private groups email only their
     * own members.
     */
    public static function isMember(bool $inPostGroup, bool $globalAdmin, bool $circleMember, bool $private): bool {
        if (!$circleMember) {
            return false;
        }
        return $inPostGroup || ($globalAdmin && !$private);
    }

    /** A comment is personal for the post author and anyone who commented before it. */
    public static function personal(string $uid, string $postAuthor, array $priorCommenters): bool {
        return $uid !== '' && ($uid === $postAuthor || in_array($uid, $priorCommenters, true));
    }

    /**
     * @param array{uid:string, enabled:bool, email:string, member:bool, level:string,
     *              globalOff:bool, personalNow:bool, personal:bool, picked:bool} $cand
     * @param array{kind:string, author:string, archived:bool, everyone:bool, onlyPicked?:bool} $event
     * @return array{send:bool, reason:string} reason is a REASON_* when send, else why not
     */
    public static function decide(array $cand, array $event): array {
        $uid = (string)$cand['uid'];
        $skip = static fn(string $why): array => ['send' => false, 'reason' => $why];
        if ($uid === '' || $uid === (string)$event['author']) {
            return $skip('author');
        }
        if ($event['archived']) {
            return $skip('archived');
        }
        if (!$cand['member']) {
            return $skip('not_member');
        }
        if (!$cand['enabled']) {
            return $skip('disabled');
        }
        if (trim((string)$cand['email']) === '') {
            return $skip('no_email');
        }
        if ($cand['globalOff']) {
            return $skip('global_off');
        }
        $level = (string)$cand['level'];
        if ($level === EmailLevelProvider::OFF) {
            return $skip('level_off');
        }
        if ($event['kind'] === self::KIND_POST && !empty($event['onlyPicked'])) {
            return $cand['picked'] ? ['send' => true, 'reason' => self::REASON_PICKED] : $skip('not_picked');
        }
        if ($level === EmailLevelProvider::IMMEDIATE) {
            return ['send' => true, 'reason' => self::REASON_LEVEL];
        }
        if ($event['kind'] === self::KIND_COMMENT && $cand['personal']
            && ($cand['personalNow'] || $level === self::LEVEL_MENTIONS)) {
            return ['send' => true, 'reason' => self::REASON_PERSONAL];
        }
        if ($event['kind'] === self::KIND_POST && $cand['picked']) {
            return ['send' => true, 'reason' => self::REASON_PICKED];
        }
        if ($event['kind'] === self::KIND_POST && $event['everyone']) {
            return ['send' => true, 'reason' => self::REASON_EVERYONE];
        }
        return $skip('not_immediate');
    }

    /**
     * The project a post belongs to for email: the lowest-id project that is
     * not archived. null when every candidate project is archived or there is none.
     *
     * @param list<array{id:int, archived:bool}> $projects
     */
    public static function primaryProject(array $projects): ?int {
        $ids = [];
        foreach ($projects as $p) {
            if (!$p['archived']) {
                $ids[] = (int)$p['id'];
            }
        }
        if ($ids === []) {
            return null;
        }
        sort($ids);
        return $ids[0];
    }

    /** "Everyone in {Group}" is for chairs and global admins only (owner Q4). */
    public static function canNotifyEveryone(string $tier): bool {
        return $tier === WorkingGroupRolePolicy::TIER_ADMIN || $tier === WorkingGroupRolePolicy::TIER_CHAIR;
    }

    /**
     * Validate an author's picks against the project's current members.
     *
     * @param list<mixed> $requested
     * @param list<string> $memberUids
     * @return array{uids:list<string>, toEveryone:bool, error:?string}
     */
    public static function picks(array $requested, bool $everyone, array $memberUids, string $author, string $authorTier): array {
        if ($everyone && !self::canNotifyEveryone($authorTier)) {
            return ['uids' => [], 'toEveryone' => false, 'error' => 'notify_everyone_forbidden'];
        }
        if (count($requested) > 200) {
            return ['uids' => [], 'toEveryone' => false, 'error' => 'notify_too_many'];
        }
        $out = [];
        foreach ($requested as $uid) {
            if (!is_string($uid) || $uid === '' || $uid === $author || $uid === self::EVERYONE) {
                continue;
            }
            if (!in_array($uid, $memberUids, true)) {
                return ['uids' => [], 'toEveryone' => false, 'error' => 'notify_not_member'];
            }
            if (!in_array($uid, $out, true)) {
                $out[] = $uid;
            }
        }
        sort($out, SORT_STRING);
        return ['uids' => $everyone ? [] : $out, 'toEveryone' => $everyone, 'error' => null];
    }

    /**
     * The rows to store for a new post's audience. 'active': every active member of the group
     * (chairs included) except the author, so each is emailed now unless their email is off.
     * 'specific': the validated picks plus the ONLY marker, so only they are emailed now.
     *
     * @param list<mixed> $requested
     * @param list<string> $memberUids
     * @param list<string> $activeUids
     * @return array{rows:list<string>, error:?string}
     */
    public static function audienceRows(string $audience, array $requested, array $memberUids, array $activeUids, string $author): array {
        if ($audience === self::AUDIENCE_ACTIVE) {
            $out = array_values(array_unique(array_filter(
                $activeUids,
                static fn($u): bool => is_string($u) && $u !== '' && $u !== $author && in_array($u, $memberUids, true),
            )));
            sort($out, SORT_STRING);
            return ['rows' => $out, 'error' => null];
        }
        if ($audience !== self::AUDIENCE_SPECIFIC) {
            return ['rows' => [], 'error' => 'notify_bad_audience'];
        }
        $p = self::picks($requested, false, $memberUids, $author, WorkingGroupRolePolicy::TIER_OBSERVER);
        return $p['error'] !== null ? ['rows' => [], 'error' => $p['error']] : ['rows' => [...$p['uids'], self::ONLY], 'error' => null];
    }

    /** `projecthub email_reply_mode`: off (default) | pilot | on. Anything unknown is off. */
    public static function replyMode(string $raw): string {
        $raw = strtolower(trim($raw));
        return in_array($raw, [self::MODE_PILOT, self::MODE_ON], true) ? $raw : self::MODE_OFF;
    }

    /** `projecthub email_reply_pilot_uids`: JSON array of uids; anything else is empty. */
    public static function pilotUids(string $raw): array {
        $v = json_decode($raw, true);
        if (!is_array($v) || !array_is_list($v)) {
            return [];
        }
        return array_values(array_unique(array_filter($v, static fn($u): bool => is_string($u) && $u !== '')));
    }

    /** Whether a reply token may exist for this uid at all (mode + pilot list). */
    public static function replyEnabledFor(string $mode, array $pilotUids, string $uid): bool {
        return $mode === self::MODE_ON || ($mode === self::MODE_PILOT && in_array($uid, $pilotUids, true));
    }

    /**
     * Reply permission now: the same write gate as the Board UI, with the tier
     * always enforced. Observers receive email but may not post by reply
     * (owner decision 9, 2026-11-23), even while the web switch is off.
     *
     * @param list<string> $projectGroups
     * @param list<string> $callerGroups
     */
    public static function mayReply(array $projectGroups, array $callerGroups, bool $instanceAdmin): bool {
        return BoardPolicy::canContribute($projectGroups, $callerGroups, $instanceAdmin, true);
    }
}

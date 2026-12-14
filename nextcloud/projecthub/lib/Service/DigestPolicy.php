<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure rules for the daily digest collector (spec project-notifications §2, §4;
 * digest plan §1). No Nextcloud dependencies, so tests/php/digest-harness.php
 * runs it under plain PHP.
 *
 * Every item the collector finds is classified by kind; keep() then decides,
 * from the project's effective email level, whether the item belongs in the
 * daily summary:
 *
 *   level      | kept in the digest
 *   -----------+-----------------------------------------------------------
 *   digest     | everything (personal items too; the portal drops any it
 *              | already sent immediately, by event key, from pn_deliveries)
 *   immediate  | digest-only kinds (unread chat summary, due cards): every
 *              | other kind is emailed as it happens
 *   mentions   | personal digest-only kinds (due cards assigned to you)
 *   off        | nothing
 *   unknown    | nothing (fail closed)
 */
final class DigestPolicy {

    public const LEVEL_IMMEDIATE = 'immediate';
    public const LEVEL_DIGEST = 'digest';
    public const LEVEL_MENTIONS = 'mentions';
    public const LEVEL_OFF = 'off';

    public const KIND_BOARD_POST = 'board_post';
    public const KIND_BOARD_COMMENT = 'board_comment';
    public const KIND_CHAT_UNREAD = 'chat_unread';
    public const KIND_CHAT_MENTION = 'chat_mention';
    public const KIND_CARD_ASSIGNED = 'card_assigned';
    public const KIND_CARD_MENTION = 'card_mention';
    public const KIND_CARD_COMMENT = 'card_comment';
    public const KIND_CARD_DUE = 'card_due';
    public const KIND_CALENDAR = 'calendar';

    /** Display order inside one group (spec §4 "Per group"). */
    public const KIND_ORDER = [
        self::KIND_BOARD_POST, self::KIND_BOARD_COMMENT, self::KIND_CHAT_MENTION, self::KIND_CHAT_UNREAD,
        self::KIND_CARD_ASSIGNED, self::KIND_CARD_MENTION, self::KIND_CARD_COMMENT, self::KIND_CARD_DUE,
        self::KIND_CALENDAR,
    ];

    /** Never emailed per event (spec §2.1): only ever a digest line. */
    private const DIGEST_ONLY = [self::KIND_CHAT_UNREAD, self::KIND_CARD_DUE];

    /** Window catch-up cap (digest §6, spec §4): never look back more than 72 h. */
    public const MAX_WINDOW = 72 * 3600;
    /** A window may end at most this far in the future (clock skew between hosts). */
    public const FUTURE_SLACK = 300;
    /** Hard cap on items in one response; the renderer applies the 5/60 display caps. */
    public const MAX_ITEMS = 300;
    public const SNIPPET_MAX = 160;
    public const DEFAULT_HOUR = 7;

    /** Talk actor types that are people (not bots, bridges or the system). */
    private const HUMAN_CHAT_ACTORS = ['users', 'guests', 'emails', 'federated_users'];

    /** Notification (app, subject) allowlist -> kind. Everything else stays out (security mail, invitations, board-shared churn). */
    private const NOTIFICATION_KINDS = [
        'spreed' => ['mention' => self::KIND_CHAT_MENTION, 'reply' => self::KIND_CHAT_MENTION],
        'deck' => ['card-assigned' => self::KIND_CARD_ASSIGNED, 'card-comment-mentioned' => self::KIND_CARD_MENTION],
    ];

    /** dav activity subjects (type calendar_event) that are someone else's change. The *_self variants are the user's own. */
    private const CALENDAR_SUBJECTS = [
        'object_add_event' => 'created',
        'object_update_event' => 'updated',
        'object_delete_event' => 'deleted',
        'object_move_to_trash_event' => 'deleted',
    ];

    public static function isDigestOnly(string $kind): bool {
        return in_array($kind, self::DIGEST_ONLY, true);
    }

    public static function keep(string $level, string $kind, bool $personal): bool {
        return match ($level) {
            self::LEVEL_DIGEST => true,
            self::LEVEL_IMMEDIATE => self::isDigestOnly($kind),
            self::LEVEL_MENTIONS => $personal && self::isDigestOnly($kind),
            default => false,
        };
    }

    /** A project contributes to the digest at all (level other than off/unknown). */
    public static function contributes(string $level): bool {
        return in_array($level, [self::LEVEL_DIGEST, self::LEVEL_IMMEDIATE, self::LEVEL_MENTIONS], true);
    }

    /**
     * Whether the scheduler should enqueue a digest job for this user: not
     * globally off and at least one project that can contribute a line. An
     * empty collect is cheap and is recorded as `empty` by the portal.
     *
     * @param list<string> $levels effective level per project
     */
    public static function eligible(bool $globalOff, array $levels): bool {
        if ($globalOff) {
            return false;
        }
        foreach ($levels as $level) {
            if (self::contributes((string)$level)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Clamp the requested window [from, to). `since` is email.since (first
     * eligibility), 0 when unset.
     *
     * @return array{from:int, to:int}|string the window, or an error code
     */
    public static function window(int $from, int $to, int $now, int $since = 0): array|string {
        if ($from < 0 || $to <= 0 || $from >= $to) {
            return 'bad_window';
        }
        if ($to > $now + self::FUTURE_SLACK) {
            return 'future_window';
        }
        $from = max($from, $to - self::MAX_WINDOW, $since);
        return ['from' => min($from, $to), 'to' => $to];
    }

    public static function inWindow(int $ts, array $window): bool {
        return $ts >= $window['from'] && $ts < $window['to'];
    }

    /** Notification ids already emailed by Nextcloud's own batcher (last_send_id) or a previous digest (cursor) are excluded. */
    public static function notificationFresh(int $id, int $lastSendId, int $after): bool {
        return $id > max($lastSendId, $after);
    }

    public static function notificationKind(string $app, string $subject): ?string {
        return self::NOTIFICATION_KINDS[$app][$subject] ?? null;
    }

    /** Deck puts the acting user third in the subject parameters of both allowlisted subjects. */
    public static function deckActor(array $params): ?string {
        $actor = $params[2] ?? null;
        return is_string($actor) && $actor !== '' ? $actor : null;
    }

    /** Talk chat notifications carry the comment id in the message parameters. */
    public static function talkCommentId(string $messageParametersJson): ?int {
        $p = json_decode($messageParametersJson, true);
        $id = is_array($p) ? ($p['commentId'] ?? null) : null;
        return is_numeric($id) && (int)$id > 0 ? (int)$id : null;
    }

    public static function isHumanChatActor(string $actorType): bool {
        return in_array($actorType, self::HUMAN_CHAT_ACTORS, true);
    }

    /** A board comment is personal when it is on the user's own post or on a post they commented on before. */
    public static function commentPersonal(string $uid, string $postAuthor, array $priorCommenters): bool {
        return $uid === $postAuthor || in_array($uid, $priorCommenters, true);
    }

    public static function calendarChange(string $subject): ?string {
        return self::CALENDAR_SUBJECTS[$subject] ?? null;
    }

    /**
     * dav activity subject parameters: {actor, calendar, object:{id, name, classified}}.
     *
     * @return array{actor:?string, eventUid:?string, name:?string, classified:bool}
     */
    public static function calendarParams(string $json): array {
        $p = json_decode($json, true);
        $p = is_array($p) ? $p : [];
        $object = is_array($p['object'] ?? null) ? $p['object'] : [];
        $actor = $p['actor'] ?? null;
        return [
            'actor' => is_string($actor) && $actor !== '' ? $actor : null,
            'eventUid' => isset($object['id']) && is_scalar($object['id']) && (string)$object['id'] !== '' ? (string)$object['id'] : null,
            'name' => isset($object['name']) && is_string($object['name']) ? $object['name'] : null,
            'classified' => !empty($object['classified']),
        ];
    }

    /**
     * The first VEVENT of an iCalendar object: start time, all-day flag and
     * lower-cased attendee/organizer addresses.
     *
     * @return array{start:?int, allDay:bool, attendees:list<string>}
     */
    public static function parseIcs(string $ics): array {
        $out = ['start' => null, 'allDay' => false, 'attendees' => []];
        $ics = preg_replace("/\r?\n[ \t]/", '', $ics) ?? $ics;
        $lines = preg_split("/\r?\n/", $ics) ?: [];
        $in = false;
        foreach ($lines as $line) {
            if (strcasecmp($line, 'BEGIN:VEVENT') === 0) {
                $in = true;
                continue;
            }
            if (strcasecmp($line, 'END:VEVENT') === 0) {
                break;
            }
            if (!$in) {
                continue;
            }
            $colon = self::valueColon($line);
            if ($colon === null) {
                continue;
            }
            $head = substr($line, 0, $colon);
            $value = substr($line, $colon + 1);
            $parts = explode(';', $head);
            $name = strtoupper($parts[0]);
            $params = [];
            foreach (array_slice($parts, 1) as $p) {
                [$k, $v] = array_pad(explode('=', $p, 2), 2, '');
                $params[strtoupper($k)] = trim($v, '"');
            }
            if ($name === 'DTSTART' && $out['start'] === null) {
                [$out['start'], $out['allDay']] = self::parseIcsDate($value, $params);
            } elseif ($name === 'ATTENDEE' || $name === 'ORGANIZER') {
                if (stripos($value, 'mailto:') === 0) {
                    $addr = strtolower(trim(substr($value, 7)));
                    if ($addr !== '' && !in_array($addr, $out['attendees'], true)) {
                        $out['attendees'][] = $addr;
                    }
                }
            }
        }
        return $out;
    }

    /** Position of the colon that separates name;params from the value (params may hold quoted colons). */
    private static function valueColon(string $line): ?int {
        $quoted = false;
        $len = strlen($line);
        for ($i = 0; $i < $len; $i++) {
            $ch = $line[$i];
            if ($ch === '"') {
                $quoted = !$quoted;
            } elseif ($ch === ':' && !$quoted) {
                return $i;
            }
        }
        return null;
    }

    /** @return array{0:?int, 1:bool} */
    private static function parseIcsDate(string $value, array $params): array {
        $value = trim($value);
        try {
            if (($params['VALUE'] ?? '') === 'DATE' || preg_match('/^\d{8}$/', $value) === 1) {
                $d = \DateTimeImmutable::createFromFormat('!Ymd', $value, new \DateTimeZone('UTC'));
                return [$d === false ? null : $d->getTimestamp(), true];
            }
            if (preg_match('/^\d{8}T\d{6}Z$/', $value) === 1) {
                $d = \DateTimeImmutable::createFromFormat('Ymd\THis\Z', $value, new \DateTimeZone('UTC'));
                return [$d === false ? null : $d->getTimestamp(), false];
            }
            if (preg_match('/^\d{8}T\d{6}$/', $value) === 1) {
                $tz = new \DateTimeZone(isset($params['TZID']) && $params['TZID'] !== '' ? $params['TZID'] : 'UTC');
                $d = \DateTimeImmutable::createFromFormat('Ymd\THis', $value, $tz);
                return [$d === false ? null : $d->getTimestamp(), false];
            }
        } catch (\Exception) {
            // unknown TZID: no start rather than a wrong one
        }
        return [null, false];
    }

    public static function isAttendee(array $attendees, string $email): bool {
        $email = strtolower(trim($email));
        return $email !== '' && in_array($email, $attendees, true);
    }

    /**
     * Plain-text snippet: control characters removed, whitespace collapsed,
     * at most $max characters, cut at a word boundary with an ellipsis.
     */
    public static function snippet(string $text, int $max = self::SNIPPET_MAX): string {
        $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text) ?? '';
        $flat = trim(preg_replace('/\s+/u', ' ', $text) ?? '');
        if (mb_strlen($flat) <= $max) {
            return $flat;
        }
        $cut = mb_substr($flat, 0, $max - 1);
        $space = mb_strrpos($cut, ' ');
        if ($space !== false && $space >= intdiv($max, 2)) {
            $cut = mb_substr($cut, 0, $space);
        }
        return rtrim($cut, " \t,.;:-") . '…';
    }

    /** email.digest_hour: 5-22, default 7 (spec §2.4). */
    public static function digestHour(string $raw): int {
        if ($raw !== '' && ctype_digit($raw)) {
            $h = (int)$raw;
            if ($h >= 5 && $h <= 22) {
                return $h;
            }
        }
        return self::DEFAULT_HOUR;
    }

    /** App config `notify_ignore_uids`: comma-separated service accounts whose actions are never notified. cms-svc always. */
    public static function ignoreUids(string $raw): array {
        $out = ['cms-svc'];
        foreach (explode(',', $raw) as $u) {
            $u = trim($u);
            if ($u !== '' && !in_array($u, $out, true)) {
                $out[] = $u;
            }
        }
        return $out;
    }

    /**
     * ProjectHub home order: categories in configured order, then
     * lead_projects, then name (spec §4). Unknown categories sort last.
     *
     * @param list<array{id:int, name:string, category:string}> $projects
     * @param list<string> $categoryKeys
     * @param list<int> $leadIds
     * @return list<array{id:int, name:string, category:string}>
     */
    public static function orderProjects(array $projects, array $categoryKeys, array $leadIds): array {
        $catRank = array_flip(array_values($categoryKeys));
        $leadRank = array_flip(array_values($leadIds));
        usort($projects, static function (array $a, array $b) use ($catRank, $leadRank): int {
            $ca = $catRank[$a['category']] ?? PHP_INT_MAX;
            $cb = $catRank[$b['category']] ?? PHP_INT_MAX;
            if ($ca !== $cb) {
                return $ca <=> $cb;
            }
            $la = $leadRank[$a['id']] ?? PHP_INT_MAX;
            $lb = $leadRank[$b['id']] ?? PHP_INT_MAX;
            if ($la !== $lb) {
                return $la <=> $lb;
            }
            return strcasecmp($a['name'], $b['name']) ?: $a['id'] <=> $b['id'];
        });
        return $projects;
    }

    /**
     * Items in project order, then kind order, then newest first.
     *
     * @param list<array{projectId:?int, kind:string, ts:int, key:string}> $items
     * @param list<int> $projectOrder
     */
    public static function sortItems(array $items, array $projectOrder): array {
        $pRank = array_flip($projectOrder);
        $kRank = array_flip(self::KIND_ORDER);
        usort($items, static function (array $a, array $b) use ($pRank, $kRank): int {
            $pa = $a['projectId'] === null ? PHP_INT_MAX : ($pRank[$a['projectId']] ?? PHP_INT_MAX - 1);
            $pb = $b['projectId'] === null ? PHP_INT_MAX : ($pRank[$b['projectId']] ?? PHP_INT_MAX - 1);
            return [$pa, $kRank[$a['kind']] ?? 99, -$a['ts'], $a['key']] <=> [$pb, $kRank[$b['kind']] ?? 99, -$b['ts'], $b['key']];
        });
        return $items;
    }

    /**
     * Drop card comments already covered by a mention notification on the same
     * card by the same actor, and repeated event keys.
     */
    public static function dedupe(array $items): array {
        $mentioned = [];
        foreach ($items as $it) {
            if ($it['kind'] === self::KIND_CARD_MENTION && isset($it['cardId'])) {
                $mentioned[$it['cardId'] . '|' . ($it['actor']['uid'] ?? '')] = true;
            }
        }
        $seen = [];
        $out = [];
        foreach ($items as $it) {
            if (isset($seen[$it['key']])) {
                continue;
            }
            if ($it['kind'] === self::KIND_CARD_COMMENT && isset($mentioned[($it['cardId'] ?? '') . '|' . ($it['actor']['uid'] ?? '')])) {
                continue;
            }
            $seen[$it['key']] = true;
            $out[] = $it;
        }
        return $out;
    }

    /** @return array{0:list<array>, 1:int} kept items and how many were cut */
    public static function cap(array $items, int $max = self::MAX_ITEMS): array {
        return [array_slice($items, 0, $max), max(0, count($items) - $max)];
    }
}

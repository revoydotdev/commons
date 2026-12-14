<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure rules for the Message Board. No Nextcloud dependencies.
 *
 * Reads are scoped to the project's own groups. While tier enforcement is on,
 * writes additionally require the caller's matching tier-active group (chairs
 * carry it too, by the lldap invariant), unless they are a global admin.
 */
final class BoardPolicy {

    public const SUBJECT_MAX = 512;
    public const MESSAGE_MAX = 20000;
    public const COMMENT_MAX = 1000;
    public const EXCERPT_MAX = 160;

    /** AC notification bitmask: activities=1, notifications=2, email=4. */
    private const NOT_NOTIFICATIONS = 2;

    /**
     * @param list<string> $projectGroups
     * @param list<string> $callerGroups
     * @return list<string>
     */
    public static function readableGroups(array $projectGroups, array $callerGroups): array {
        $out = [];
        foreach ($projectGroups as $g) {
            $g = (string)$g;
            if ($g === '' || $g === 'everyone') {
                continue;
            }
            if (in_array($g, $callerGroups, true) && !in_array($g, $out, true)) {
                $out[] = $g;
            }
        }
        return $out;
    }

    /**
     * Project members can contribute only when they are active in that same
     * project. Global admins (GlobalAdmins) bypass the tier gate. With
     * enforcement off every reader may contribute (pre-tier behaviour).
     *
     * @param list<string> $projectGroups
     * @param list<string> $callerGroups
     */
    public static function canContribute(array $projectGroups, array $callerGroups, bool $isGlobalAdmin = false, bool $enforced = true): bool {
        if (!$enforced || $isGlobalAdmin) {
            return true;
        }
        $memberships = array_fill_keys(array_map(
            static fn(string $group): string => strtolower(trim($group)),
            $callerGroups,
        ), true);
        if (isset($memberships[GlobalAdmins::group()]) || isset($memberships[GlobalAdmins::LEGACY_GROUP])) {
            return true;
        }
        foreach ($projectGroups as $projectGroup) {
            $projectGroup = strtolower(trim($projectGroup));
            if (!str_starts_with($projectGroup, 'proj-') || $projectGroup === GlobalAdmins::LEGACY_GROUP) {
                continue;
            }
            $activeGroup = 'tier-active-' . substr($projectGroup, strlen('proj-'));
            if (isset($memberships[$activeGroup])) {
                return true;
            }
        }
        return false;
    }

    /**
     * Who is told about a new comment: the post author and everyone who
     * already commented, never the commenter, no blanks, no repeats.
     *
     * @param list<string> $priorCommenters
     * @return list<string>
     */
    public static function recipients(string $postAuthor, array $priorCommenters, string $actor): array {
        $out = [];
        foreach (array_merge([$postAuthor], $priorCommenters) as $uid) {
            $uid = (string)$uid;
            if ($uid === '' || $uid === $actor || in_array($uid, $out, true)) {
                continue;
            }
            $out[] = $uid;
        }
        return $out;
    }

    /** In-app notifications only: Message Board posts never email (notification spec section 3). */
    public static function notificationTypes(): int {
        return self::NOT_NOTIFICATIONS;
    }

    public static function clean(string $text): string {
        $text = str_replace(["\r\n", "\r"], "\n", $text);
        $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $text) ?? '';
        return trim($text);
    }

    /**
     * Reduce markdown (post bodies are imported from Basecamp) to plain text for
     * list excerpts. Text without markdown syntax comes back unchanged.
     */
    public static function plainText(string $md): string {
        $t = str_replace(["\r\n", "\r"], "\n", $md);
        // Fenced code markers are dropped; the code itself stays.
        $t = preg_replace('/^\s*(```|~~~)[^\n]*$/m', '', $t) ?? $t;
        // Images and links keep their text (the URL is noise in an excerpt).
        $t = preg_replace('/!\[([^\]]*)\]\([^)\n]*\)/', '$1', $t) ?? $t;
        $t = preg_replace('/\[([^\]]+)\]\([^)\n]*\)/', '$1', $t) ?? $t;
        // Bare autolinks: <https://example.org> -> https://example.org
        $t = preg_replace('/<(https?:\/\/[^>\s]+)>/', '$1', $t) ?? $t;
        // Block markers at the start of a line: headings, quotes, lists.
        $t = preg_replace('/^[ \t]{0,3}#{1,6}[ \t]+/m', '', $t) ?? $t;
        $t = preg_replace('/^[ \t]*(?:>[ \t]?)+/m', '', $t) ?? $t;
        $t = preg_replace('/^[ \t]*[-*+][ \t]+/m', '', $t) ?? $t;
        $t = preg_replace('/^[ \t]*\d+[.)][ \t]+/m', '', $t) ?? $t;
        // Inline emphasis, strikethrough and code spans. The delimiters must hug
        // the text, so arithmetic such as "5 * 3" is left alone.
        $t = preg_replace('/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/', '$2', $t) ?? $t;
        $t = preg_replace('/~~(?=\S)(.+?)(?<=\S)~~/', '$1', $t) ?? $t;
        $t = preg_replace('/(?<![\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/', '$1', $t) ?? $t;
        $t = preg_replace('/(?<![\w])_(?=\S)(.+?)(?<=\S)_(?![\w])/', '$1', $t) ?? $t;
        $t = preg_replace('/`+([^`\n]+)`+/', '$1', $t) ?? $t;
        return $t;
    }

    public static function excerpt(string $text, int $max = self::EXCERPT_MAX): string {
        $flat = trim(preg_replace('/\s+/u', ' ', self::plainText($text)) ?? '');
        if (mb_strlen($flat) <= $max) {
            return $flat;
        }
        return rtrim(mb_substr($flat, 0, $max - 1)) . '…';
    }

    /** @return string|null error code, or null when valid */
    /** User value holding a person's unsent new post for one project (one draft per project). */
    public static function draftKey(int $projectId): string {
        return 'board_draft.' . $projectId;
    }

    /**
     * Pure: a stored or submitted draft, trimmed to the post limits. null when it holds
     * nothing worth keeping (no subject and no message), which means "delete the draft".
     *
     * @return array{subject:string, message:string, audience:string, picked:list<string>, ts:int}|null
     */
    public static function normalizeDraft(mixed $raw, int $now): ?array {
        if (!is_array($raw)) {
            return null;
        }
        $subject = mb_substr(is_string($raw['subject'] ?? null) ? $raw['subject'] : '', 0, self::SUBJECT_MAX);
        $message = mb_substr(is_string($raw['message'] ?? null) ? $raw['message'] : '', 0, self::MESSAGE_MAX);
        if (trim($subject) === '' && trim($message) === '') {
            return null;
        }
        $audience = ($raw['audience'] ?? '') === 'specific' ? 'specific' : 'active';
        $picked = [];
        foreach (is_array($raw['picked'] ?? null) ? $raw['picked'] : [] as $uid) {
            if (is_string($uid) && preg_match('/^[A-Za-z0-9._@-]{1,64}$/', $uid) === 1 && !in_array($uid, $picked, true)) {
                $picked[] = $uid;
            }
            if (count($picked) >= 200) {
                break;
            }
        }
        $ts = isset($raw['ts']) && is_int($raw['ts']) ? $raw['ts'] : $now;
        return ['subject' => $subject, 'message' => $message, 'audience' => $audience, 'picked' => $picked, 'ts' => $ts];
    }

    public static function validatePost(string $subject, string $message): ?string {
        if ($subject === '') {
            return 'subject_required';
        }
        if (mb_strlen($subject) > self::SUBJECT_MAX) {
            return 'subject_too_long';
        }
        if (mb_strlen($message) > self::MESSAGE_MAX) {
            return 'message_too_long';
        }
        return null;
    }

    /**
     * $suffix is whatever the writer will append (the email-reply marker). It counts toward
     * the limit because core's setMessage() checks the final text, so a reply that passes here
     * can never throw MessageTooLongException on save. The empty check ignores it.
     */
    public static function validateComment(string $text, string $suffix = ''): ?string {
        if ($text === '') {
            return 'text_required';
        }
        if (mb_strlen($text . $suffix) > self::COMMENT_MAX) {
            return 'text_too_long';
        }
        return null;
    }
}

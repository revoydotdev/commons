<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure rules for per-user group options. No Nextcloud dependencies.
 *
 * Stored as IConfig user values in app `projecthub`:
 *   notify.<collectiveId>  'all' | 'mentions' | 'off'   (default 'all')
 */
final class GroupOptionsPolicy {

    public const NOTIFY_LEVELS = ['all', 'mentions', 'off'];
    public const DEFAULT_NOTIFY = 'all';

    /** Unknown or missing stored values fall back to the default. */
    public static function parseNotify(?string $raw): string {
        $raw = strtolower(trim((string)$raw));
        return in_array($raw, self::NOTIFY_LEVELS, true) ? $raw : self::DEFAULT_NOTIFY;
    }

    /**
     * Validate a PUT body. Returns [changes, error]; changes holds only the
     * keys that were supplied. Anything of the wrong type or outside the
     * allowed set is an error.
     *
     * @return array{0: array{notify?: string}, 1: ?string}
     */
    public static function validate(array $body): array {
        $out = [];
        if (array_key_exists('notify', $body)) {
            if (!is_string($body['notify']) || !in_array($body['notify'], self::NOTIFY_LEVELS, true)) {
                return [[], 'invalid_notify'];
            }
            $out['notify'] = $body['notify'];
        }
        if ($out === []) {
            return [[], 'nothing_to_update'];
        }
        return [$out, null];
    }

    /**
     * Batch ids: absent or null means "every listed group"; otherwise a non-empty
     * list of positive ints (numeric strings accepted, duplicates dropped).
     * Returns [ids|null, error].
     *
     * @return array{0: ?list<int>, 1: ?string}
     */
    public static function parseIds(mixed $raw): array {
        if ($raw === null) {
            return [null, null];
        }
        if (!is_array($raw) || $raw === [] || !array_is_list($raw)) {
            return [null, 'invalid_ids'];
        }
        $ids = [];
        foreach ($raw as $v) {
            if (is_string($v) && ctype_digit($v)) {
                $v = (int)$v;
            }
            if (!is_int($v) || $v < 1) {
                return [null, 'invalid_ids'];
            }
            $ids[$v] = $v;
        }
        return [array_values($ids), null];
    }

    /**
     * Whether a comment recipient gets a notification. 'mentions' means only a
     * direct reply to them, i.e. they wrote the post being commented on.
     */
    public static function shouldNotify(string $effectiveLevel, string $recipient, string $postAuthor): bool {
        return match ($effectiveLevel) {
            'off' => false,
            'mentions' => $recipient !== '' && $recipient === $postAuthor,
            default => true,
        };
    }

    /**
     * Sort by category (display order), then name.
     *
     * @param list<array> $groups
     * @param list<string> $categoryOrder
     * @return list<array>
     */
    public static function sortGroups(array $groups, array $categoryOrder): array {
        usort($groups, static function (array $a, array $b) use ($categoryOrder): int {
            $ca = array_search($a['category'], $categoryOrder, true);
            $cb = array_search($b['category'], $categoryOrder, true);
            $ca = $ca === false ? PHP_INT_MAX : $ca;
            $cb = $cb === false ? PHP_INT_MAX : $cb;
            return $ca <=> $cb ?: strcasecmp($a['name'], $b['name']);
        });
        return $groups;
    }
}

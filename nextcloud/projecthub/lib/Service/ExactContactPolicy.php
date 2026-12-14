<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * What the ProjectHub people address book (Contacts\ExactMatchAddressBook, 1.42.0) answers. Pure:
 * no Nextcloud classes, so tests/php/exact-contact-harness.php runs it without a server.
 *
 * The system address book is off on purpose (member addresses are private), so Calendar's attendee
 * box and other contacts-manager searches found nobody. This book answers only someone who already
 * knows the account: the whole primary email address, or the exact user id, case-insensitive. It
 * never enumerates (an empty term, a wildcard or a partial term returns nothing) and returns at
 * most MAX_RESULTS contacts.
 */
final class ExactContactPolicy {

    public const MAX_RESULTS = 10;

    private const UID_PATTERN = "/^[a-zA-Z0-9 _.@\\-']{1,64}$/";

    /**
     * The lookups a search may make: by email only when EMAIL is among the searched properties and
     * the term is a whole address; by user id only when UID is searched and the term is a valid id.
     *
     * @return array{email:?string, uid:?string}
     */
    public static function terms(mixed $pattern, mixed $searchProperties): array {
        $none = ['email' => null, 'uid' => null];
        $term = is_string($pattern) ? trim($pattern) : '';
        if ($term === '' || strlen($term) > 254 || preg_match('/[*%?]/', $term) === 1) {
            return $none;
        }
        $props = [];
        foreach (is_array($searchProperties) ? $searchProperties : [] as $p) {
            if (is_string($p)) {
                $props[strtoupper($p)] = true;
            }
        }
        return [
            'email' => isset($props['EMAIL']) && filter_var($term, FILTER_VALIDATE_EMAIL) !== false ? $term : null,
            'uid' => isset($props['UID']) && preg_match(self::UID_PATTERN, $term) === 1 ? $term : null,
        ];
    }

    /** The stored address is the term, whole, ignoring case. */
    public static function sameAddress(?string $stored, string $term): bool {
        $stored = trim((string)$stored);
        return $stored !== '' && strcasecmp($stored, trim($term)) === 0;
    }

    /** The user id is the term, whole, ignoring case. */
    public static function sameUid(string $uid, string $term): bool {
        return $uid !== '' && strcasecmp($uid, trim($term)) === 0;
    }

    /**
     * One contact in the shape the contacts manager's consumers read (Calendar's ContactsService:
     * FN, EMAIL as a list, PHOTO as "VALUE=uri:<http url>"). No isLocalSystemBook flag: this is not
     * the system book, so Calendar does not apply its group-enumeration rules to it.
     *
     * @return array{UID:string, FN:string, EMAIL:list<string>, PHOTO?:string}
     */
    public static function row(string $uid, string $displayName, string $email, string $photoUrl = ''): array {
        $row = ['UID' => $uid, 'FN' => $displayName !== '' ? $displayName : $uid, 'EMAIL' => [$email]];
        if (str_starts_with($photoUrl, 'http')) {
            $row['PHOTO'] = 'VALUE=uri:' . $photoUrl;
        }
        return $row;
    }

    /** Result cap: never more than MAX_RESULTS, and the caller's own limit when smaller. */
    public static function limit(mixed $options): int {
        $limit = is_array($options) && isset($options['limit']) && is_int($options['limit']) ? $options['limit'] : self::MAX_RESULTS;
        return max(0, min(self::MAX_RESULTS, $limit));
    }
}

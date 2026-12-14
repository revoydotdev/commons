<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure rules for the per-working-group "Active members" address books. No Nextcloud
 * dependencies, so tests/php/active-contacts-harness.php can exercise it directly.
 *
 * Book:    owned by the contacts service user, uri ph-active-<slug>, displayname
 *          "<collective name> – Active members".
 * Cards:   one vCard 4.0 per enabled active member, uri ph-<uid>.vcf, UID ph-<uid>.
 * Shares:  read-only to principals/groups/tier-active-<slug> and principals/groups/org-admins
 *          (GlobalAdmins::group(); a legacy-superadmin share is replaced on the next sync).
 */
final class ActiveContactsPolicy {

    public const BOOK_PREFIX = 'ph-active-';
    public const CARD_PREFIX = 'ph-';
    public const DEFAULT_OWNER = 'org-contacts';
    private const DASH_SUFFIX = " \u{2013} Active members";

    /** "proj-foo" -> "foo"; null for anything that is not a plain project group. */
    public static function slugFor(?string $projGroup): ?string {
        if ($projGroup === null || $projGroup === GlobalAdmins::LEGACY_GROUP) {
            return null;
        }
        return preg_match('/^proj-([a-z0-9][a-z0-9-]*)$/', $projGroup, $m) === 1 ? $m[1] : null;
    }

    public static function bookUri(string $slug): string {
        return self::BOOK_PREFIX . $slug;
    }

    /** True for a book uri this app owns (ph-active-<valid slug>). */
    public static function isOwnedBookUri(string $uri): bool {
        return preg_match('/^ph-active-([a-z0-9][a-z0-9-]*)$/', $uri, $m) === 1;
    }

    public static function slugFromBookUri(string $uri): ?string {
        return self::isOwnedBookUri($uri) ? substr($uri, strlen(self::BOOK_PREFIX)) : null;
    }

    public static function bookDisplayName(string $collectiveName): string {
        return trim($collectiveName) . self::DASH_SUFFIX;
    }

    public static function cardUri(string $uid): string {
        return self::CARD_PREFIX . $uid . '.vcf';
    }

    public static function cardUid(string $uid): string {
        return self::CARD_PREFIX . $uid;
    }

    /** Escape a vCard text value (RFC 6350 section 3.4). */
    public static function escapeText(string $value): string {
        $value = str_replace(["\r\n", "\r", "\n"], "\n", $value);
        return str_replace(['\\', ',', ';', "\n"], ['\\\\', '\\,', '\\;', '\\n'], $value);
    }

    /**
     * One vCard 4.0 with only UID and FN. No EMAIL, ever (2026-12-02): members reach each
     * other through Talk; email addresses are for global admins only, and ContactsMenu\MessageProvider
     * adds an email action for those viewers alone.
     */
    public static function vcard(string $uid, string $displayName): string {
        $fn = trim($displayName) !== '' ? trim($displayName) : $uid;
        return implode("\r\n", [
            'BEGIN:VCARD',
            'VERSION:4.0',
            'UID:' . self::cardUid($uid),
            'FN:' . self::escapeText($fn),
            'END:VCARD',
        ]) . "\r\n";
    }

    /** The local uid behind one of our cards (UID ph-<uid>), or null for any other UID. */
    public static function uidFromCardUid(?string $cardUid): ?string {
        if ($cardUid === null || !str_starts_with($cardUid, 'ph-')) {
            return null;
        }
        $uid = substr($cardUid, 3);
        return preg_match('/^[A-Za-z0-9._@-]+$/', $uid) === 1 ? $uid : null;
    }

    /**
     * @param list<array{uid:string, displayName:string}> $members enabled active members
     * @return array<string, string> card uri => vCard data
     */
    public static function desiredCards(array $members): array {
        $cards = [];
        foreach ($members as $m) {
            if (preg_match('/^[A-Za-z0-9._@-]+$/', $m['uid']) !== 1) {
                continue;
            }
            $cards[self::cardUri($m['uid'])] = self::vcard($m['uid'], $m['displayName']);
        }
        ksort($cards);
        return $cards;
    }

    /**
     * @param array<string, string> $desired  card uri => vCard data
     * @param array<string, string> $existing card uri => stored carddata
     * @return array{create:list<string>, update:list<string>, delete:list<string>}
     */
    public static function diffCards(array $desired, array $existing): array {
        $create = $update = $delete = [];
        foreach ($desired as $uri => $data) {
            if (!array_key_exists($uri, $existing)) {
                $create[] = $uri;
            } elseif ($existing[$uri] !== $data) {
                $update[] = $uri;
            }
        }
        foreach (array_keys($existing) as $uri) {
            if (!array_key_exists($uri, $desired)) {
                $delete[] = $uri;
            }
        }
        return ['create' => $create, 'update' => $update, 'delete' => $delete];
    }

    public static function groupPrincipal(string $gid): string {
        return 'principals/groups/' . urlencode($gid);
    }

    public static function ownerPrincipal(string $uid): string {
        return 'principals/users/' . $uid;
    }

    /** @return list<string> principals (no "principal:" prefix) that may read the book */
    public static function readerPrincipals(string $slug): array {
        return [
            self::groupPrincipal('tier-active-' . $slug),
            self::groupPrincipal(GlobalAdmins::group()),
        ];
    }

    /** Strip the "principal:" prefix Nextcloud uses in share hrefs. */
    public static function normalizePrincipal(string $href): string {
        return str_starts_with($href, 'principal:') ? substr($href, strlen('principal:')) : $href;
    }

    /**
     * Shares to remove and add so the book is shared read-only with exactly the desired readers.
     * Removals must be applied in a separate updateShares() call before additions: the backend
     * processes "add" before "remove" in one call.
     *
     * @param list<string> $desiredPrincipals principals/groups/... (no prefix)
     * @param list<array{href:string, readOnly:bool}> $existing from CardDavBackend::getShares()
     * @return array{add:list<array{href:string, commonName:string, readOnly:bool}>, remove:list<string>}
     */
    public static function sharePlan(array $desiredPrincipals, array $existing): array {
        $add = [];
        $remove = [];
        $kept = [];
        foreach ($existing as $share) {
            $p = self::normalizePrincipal((string)$share['href']);
            $wanted = in_array($p, $desiredPrincipals, true);
            if ($wanted && $share['readOnly'] === true && !isset($kept[$p])) {
                $kept[$p] = true;
            } else {
                $remove[] = (string)$share['href'];
            }
        }
        foreach ($desiredPrincipals as $p) {
            if (!isset($kept[$p])) {
                $add[] = [
                    'href' => 'principal:' . $p,
                    'commonName' => rawurldecode(basename($p)),
                    'readOnly' => true,
                ];
            }
        }
        return ['add' => $add, 'remove' => $remove];
    }
}

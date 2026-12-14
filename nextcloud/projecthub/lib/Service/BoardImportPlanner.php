<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure logic for occ projecthub:import-board (Basecamp messages and comments into
 * the Message Board). No Nextcloud types, so it is unit-tested directly.
 */
final class BoardImportPlanner {

    public const SUBJECT_MAX = 512;
    public const MESSAGE_MAX = 20000;
    /** Collective 51 is the continuity "Basecamp Archive"; never a board target. */
    public const FORBIDDEN_COLLECTIVES = [51];

    /**
     * Gmail treats a.b@gmail.com, ab@gmail.com and ab+tag@gmail.com as one mailbox,
     * and googlemail.com as gmail.com. Everything else is only lower-cased.
     */
    public static function canonicalEmail(string $email): string {
        $email = strtolower(trim($email));
        $at = strrpos($email, '@');
        if ($at === false) {
            return $email;
        }
        $local = substr($email, 0, $at);
        $domain = substr($email, $at + 1);
        if ($domain === 'gmail.com' || $domain === 'googlemail.com') {
            $local = str_replace('.', '', explode('+', $local, 2)[0]);
            $domain = 'gmail.com';
        }
        return $local . '@' . $domain;
    }

    /**
     * Index uid by canonical email. A canonical address held by two different
     * accounts maps to null: attributing to either would be a guess.
     *
     * @param iterable<array{uid:string, email:?string}> $users
     * @return array<string, ?string>
     */
    public static function buildEmailIndex(iterable $users): array {
        $index = [];
        foreach ($users as $u) {
            $email = (string)($u['email'] ?? '');
            if ($email === '') {
                continue;
            }
            $key = self::canonicalEmail($email);
            if (array_key_exists($key, $index) && $index[$key] !== $u['uid']) {
                $index[$key] = null;
            } elseif (!array_key_exists($key, $index)) {
                $index[$key] = (string)$u['uid'];
            }
        }
        return $index;
    }

    /** Lower-case, drop "(she/her)" style asides, collapse everything that is not a letter or digit. */
    public static function normalizeName(string $name): string {
        $name = preg_replace('/\([^)]*\)/u', ' ', $name) ?? '';
        return trim(preg_replace('/[^\p{L}\p{N}]+/u', ' ', mb_strtolower($name)) ?? '');
    }

    /**
     * Index uid by normalised display name; a name two accounts share maps to null.
     *
     * @param iterable<array{uid:string, name:?string}> $users
     * @return array<string, ?string>
     */
    public static function buildNameIndex(iterable $users): array {
        $index = [];
        foreach ($users as $u) {
            $key = self::normalizeName((string)($u['name'] ?? ''));
            // A bare uid-looking name (no space) is too weak to attribute on.
            if ($key === '' || !str_contains($key, ' ')) {
                continue;
            }
            if (array_key_exists($key, $index) && $index[$key] !== $u['uid']) {
                $index[$key] = null;
            } elseif (!array_key_exists($key, $index)) {
                $index[$key] = (string)$u['uid'];
            }
        }
        return $index;
    }

    /** Basecamp masks addresses ("a\u{2022}\u{2022}@\u{2022}\u{2022}.com") for this token; those cannot match. */
    public static function usableEmail(?string $email): bool {
        return $email !== null && str_contains($email, '@') && !str_contains($email, "\u{2022}") && !str_contains($email, '*');
    }

    /**
     * Who a Basecamp person becomes in Nextcloud. Order: explicit author map (by Basecamp
     * person id), then a real email (Gmail dot-stripping applies), then a unique full-name
     * match. Anything else, including ambiguity, falls back to the service user.
     *
     * @param array{bcId?:?string, name?:?string, email?:?string} $creator
     * @param array<string, ?string> $emailIndex from buildEmailIndex()
     * @param array<string, ?string> $nameIndex from buildNameIndex()
     * @param array<string, string> $overrides Basecamp person id => uid (already checked to exist)
     * @return array{uid:string, fallback:bool, via:string}
     */
    public static function attribute(array $creator, array $emailIndex, array $nameIndex, array $overrides, string $fallbackUid): array {
        $id = (string)($creator['bcId'] ?? '');
        if ($id !== '' && isset($overrides[$id])) {
            return ['uid' => $overrides[$id], 'fallback' => false, 'via' => 'map'];
        }
        $email = $creator['email'] ?? null;
        if (self::usableEmail($email)) {
            $uid = $emailIndex[self::canonicalEmail((string)$email)] ?? null;
            if ($uid !== null) {
                return ['uid' => $uid, 'fallback' => false, 'via' => 'email'];
            }
        }
        $key = self::normalizeName((string)($creator['name'] ?? ''));
        if ($key !== '' && ($nameIndex[$key] ?? null) !== null) {
            return ['uid' => $nameIndex[$key], 'fallback' => false, 'via' => 'name'];
        }
        return ['uid' => $fallbackUid, 'fallback' => true, 'via' => 'fallback'];
    }

    /** First line credit used when the Basecamp author has no Nextcloud account. */
    public static function withByline(string $markdown, string $name, bool $fallback): string {
        if (!$fallback) {
            return $markdown;
        }
        $name = trim(preg_replace('/\s+/u', ' ', str_replace(['_', '*'], '', $name)) ?? '');
        $name = $name !== '' ? $name : 'unknown';
        return '_Originally posted by ' . $name . "_\n\n" . $markdown;
    }

    public static function subject(string $subject): string {
        $subject = trim(preg_replace('/\s+/u', ' ', $subject) ?? '');
        if ($subject === '') {
            $subject = '(untitled)';
        }
        if (mb_strlen($subject) > self::SUBJECT_MAX) {
            $subject = rtrim(mb_substr($subject, 0, self::SUBJECT_MAX - 1)) . '…';
        }
        return $subject;
    }

    public static function body(string $markdown): string {
        $text = BoardPolicy::clean($markdown);
        if (mb_strlen($text) > self::MESSAGE_MAX) {
            $text = rtrim(mb_substr($text, 0, self::MESSAGE_MAX - 1)) . '…';
        }
        return $text;
    }

    /**
     * Comment text. Not capped on import, but core's ICommentsManager hydrates every read
     * through setMessage() with the 1000-character default and throws on a longer row, so
     * imported comments must be read straight from oc_comments (see AttachBoardFiles::linkComment).
     */
    public static function comment(string $markdown): string {
        return BoardPolicy::clean($markdown);
    }

    /** Parse an ISO-8601 timestamp to epoch seconds; null when unusable. */
    public static function epoch(?string $iso): ?int {
        if ($iso === null || trim($iso) === '') {
            return null;
        }
        $t = strtotime($iso);
        return $t === false ? null : $t;
    }

    /**
     * Structural validation of one project bundle.
     *
     * @return list<string> problems; empty when the bundle is importable
     */
    public static function validateBundle(mixed $b): array {
        $errors = [];
        if (!is_array($b)) {
            return ['bundle is not an object'];
        }
        if (($b['version'] ?? null) !== 1) {
            $errors[] = 'unsupported bundle version';
        }
        $cid = $b['collectiveId'] ?? null;
        if (!is_int($cid) || $cid <= 0) {
            $errors[] = 'collectiveId missing';
        } elseif (in_array($cid, self::FORBIDDEN_COLLECTIVES, true)) {
            $errors[] = "collective $cid is the Basecamp Archive and cannot be a target";
        }
        if (!is_array($b['messages'] ?? null)) {
            return array_merge($errors, ['messages missing']);
        }
        $seen = [];
        foreach ($b['messages'] as $i => $m) {
            $id = is_array($m) ? (string)($m['bcId'] ?? '') : '';
            if ($id === '' || !isset($m['subject'], $m['markdown']) || self::epoch($m['createdAt'] ?? null) === null) {
                $errors[] = "message #$i: bcId, subject, markdown and a valid createdAt are required";
                continue;
            }
            if (isset($seen[$id])) {
                $errors[] = "message $id duplicated";
            }
            $seen[$id] = true;
            foreach ($m['comments'] ?? [] as $j => $c) {
                if (!is_array($c) || (string)($c['bcId'] ?? '') === '' || !isset($c['markdown']) || self::epoch($c['createdAt'] ?? null) === null) {
                    $errors[] = "message $id comment #$j: bcId, markdown and a valid createdAt are required";
                }
            }
        }
        return $errors;
    }
}

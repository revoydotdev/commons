<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure rules for the admin "Manage groups" area. No Nextcloud dependencies.
 *
 * Categories live in app config `projecthub` key `categories`, a JSON list of
 * {key,label} in display order. Unset defaults to [] (empty list).
 */
final class GroupAdminPolicy {


    /** Fallback bucket for groups without a (valid) category. Never deletable. */
    public const FALLBACK_KEY = 'other';

    public const MAX_NAME = 120;
    public const MAX_KEY = 40;

    /** @var list<array{key:string,label:string}> */
    public const DEFAULT_CATEGORIES = [];

    /** Order in which a rename touches things: pin first, the collective next. */
    public const RENAME_STEPS = ['pin', 'collective', 'groupfolder', 'talk', 'deck', 'calendar'];

    public static function isValidKey(string $key): bool {
        return preg_match('/^[a-z0-9][a-z0-9-]{0,' . (self::MAX_KEY - 1) . '}$/', $key) === 1;
    }

    /**
     * Parse the stored categories. Anything unusable gives the defaults ([]);
     * invalid or duplicate entries are dropped; a non-empty list always keeps
     * the fallback `other` bucket.
     *
     * @return list<array{key:string,label:string}>
     */
    public static function parseCategories(?string $raw): array {
        if ($raw === null || trim($raw) === '') {
            return self::DEFAULT_CATEGORIES;
        }
        $data = json_decode($raw, true);
        if (!is_array($data)) {
            return self::DEFAULT_CATEGORIES;
        }
        $out = [];
        $seen = [];
        foreach ($data as $row) {
            if (!is_array($row) || !isset($row['key'], $row['label']) || !is_string($row['key']) || !is_string($row['label'])) {
                continue;
            }
            $key = $row['key'];
            [$label, $err] = self::validateName($row['label']);
            if ($err !== null || !self::isValidKey($key) || isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $out[] = ['key' => $key, 'label' => $label];
        }
        if ($out === []) {
            return self::DEFAULT_CATEGORIES;
        }
        if (!isset($seen[self::FALLBACK_KEY])) {
            $out[] = ['key' => self::FALLBACK_KEY, 'label' => 'Other groups'];
        }
        return $out;
    }

    /** @param list<array{key:string,label:string}> $categories */
    public static function serializeCategories(array $categories): string {
        return json_encode(array_values($categories), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    /**
     * @param list<array{key:string,label:string}> $categories
     * @return list<string>
     */
    public static function keys(array $categories): array {
        return array_column($categories, 'key');
    }

    /**
     * Trim, non-empty, at most 120 characters, no slash.
     *
     * @return array{0:string,1:?string} [name, error]
     */
    public static function validateName(mixed $raw): array {
        if (!is_string($raw)) {
            return ['', 'invalid_name'];
        }
        $name = trim($raw);
        if ($name === '') {
            return ['', 'empty_name'];
        }
        if (mb_strlen($name) > self::MAX_NAME) {
            return ['', 'name_too_long'];
        }
        if (str_contains($name, '/')) {
            return ['', 'name_has_slash'];
        }
        return [$name, null];
    }

    /** Lowercase ASCII slug; labels without any ASCII letter or digit become "category". */
    public static function slugify(string $label): string {
        $s = strtolower(trim($label));
        $s = preg_replace('/[^a-z0-9]+/', '-', $s) ?? '';
        $s = trim($s, '-');
        $s = rtrim(substr($s, 0, self::MAX_KEY), '-');
        return $s === '' ? 'category' : $s;
    }

    /**
     * Slug of the label, suffixed -2, -3, ... until unused.
     *
     * @param list<string> $existing
     */
    public static function uniqueKey(string $label, array $existing): string {
        $base = self::slugify($label);
        $key = $base;
        $n = 2;
        while (in_array($key, $existing, true)) {
            $suffix = '-' . $n++;
            $key = rtrim(substr($base, 0, self::MAX_KEY - strlen($suffix)), '-') . $suffix;
        }
        return $key;
    }

    /** @param list<array{key:string,label:string}> $categories */
    public static function labelTaken(array $categories, string $label, ?string $exceptKey = null): bool {
        foreach ($categories as $c) {
            if ($c['key'] !== $exceptKey && mb_strtolower($c['label']) === mb_strtolower($label)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Validate a PUT /api/admin/groups/{id} body. Returns [changes, error].
     *
     * @param list<string> $categoryKeys
     * @return array{0: array{name?:string, category?:string}, 1: ?string}
     */
    public static function validateGroupUpdate(array $body, array $categoryKeys): array {
        $out = [];
        if (array_key_exists('name', $body)) {
            [$name, $err] = self::validateName($body['name']);
            if ($err !== null) {
                return [[], $err];
            }
            $out['name'] = $name;
        }
        if (array_key_exists('category', $body)) {
            if (!is_string($body['category']) || !in_array($body['category'], $categoryKeys, true)) {
                return [[], 'invalid_category'];
            }
            $out['category'] = $body['category'];
        }
        if ($out === []) {
            return [[], 'nothing_to_update'];
        }
        return [$out, null];
    }

    /**
     * Category of a group: a configured override wins, then the name decides
     * ("... Hub", "... Working Group"), else the fallback. Only configured
     * keys are ever returned.
     *
     * @param list<string> $keys
     */
    public static function categoryFor(string $name, string $override, array $keys): string {
        $override = strtolower(trim($override));
        if ($override !== '' && in_array($override, $keys, true)) {
            return $override;
        }
        $guess = self::FALLBACK_KEY;
        if (preg_match('/\bhub\b/i', $name) === 1) {
            $guess = 'hubs';
        } elseif (preg_match('/\bworking group\b/i', $name) === 1) {
            $guess = 'working-groups';
        }
        return in_array($guess, $keys, true) ? $guess : self::FALLBACK_KEY;
    }

    /**
     * Group the list by category in category order, name-sorted inside. Empty
     * categories are kept (Manage groups shows them), unless $dropEmpty.
     *
     * @param list<array{key:string,label:string}> $categories
     * @param list<array{name:string,category:string}> $groups
     * @return list<array{key:string,label:string,groups:list<array>}>
     */
    public static function section(array $categories, array $groups, bool $dropEmpty = false): array {
        $by = [];
        foreach ($categories as $c) {
            $by[$c['key']] = [];
        }
        foreach ($groups as $g) {
            $k = isset($by[$g['category']]) ? $g['category'] : self::FALLBACK_KEY;
            $by[$k][] = $g;
        }
        $out = [];
        foreach ($categories as $c) {
            $list = $by[$c['key']];
            usort($list, static fn(array $a, array $b): int => strcasecmp($a['name'], $b['name']));
            if ($dropEmpty && $list === []) {
                continue;
            }
            $out[] = ['key' => $c['key'], 'label' => $c['label'], 'groups' => $list];
        }
        return $out;
    }

    /**
     * A category may be deleted when it is not the fallback and no group sits in it.
     *
     * @param list<array{category:string}> $groups
     * @return string|null error code, null when deletable
     */
    public static function deleteBlocker(string $key, array $groups): ?string {
        if ($key === self::FALLBACK_KEY) {
            return 'protected';
        }
        foreach ($groups as $g) {
            if ($g['category'] === $key) {
                return 'not_empty';
            }
        }
        return null;
    }

    /** Admin gate: membership of a global-admin lldap group, nothing broader. */
    public static function canManage(?string $uid, callable $isInGroup): bool {
        return $uid !== null && $uid !== '' && GlobalAdmins::isMemberVia($uid, $isInGroup);
    }

    /**
     * Names to give each system for a group renamed to $name, matching the
     * conventions ResourceResolver looks resources up by.
     *
     * @return array{collective:string,groupfolder:string,talk:string,deck:string,calendar:string}
     */
    public static function renameTargets(string $name): array {
        return [
            'collective' => $name,
            'groupfolder' => $name,
            'talk' => $name . ' – Chat',
            'deck' => $name,
            'calendar' => $name . ' Schedule',
        ];
    }

    /**
     * Run a rename. $steps maps step name to a closure returning 'ok' or
     * 'skipped' (or throwing). `pin` runs first and must succeed. If the
     * collective step fails nothing else is touched, so the group name and its
     * resources never disagree. Later steps are independent.
     *
     * @param array<string, callable():string> $steps
     * @return array{pinned:bool, order:list<string>, result:array<string,string>, errors:array<string,string>}
     */
    public static function runRename(array $steps): array {
        $order = [];
        $result = ['collective' => 'skipped', 'groupfolder' => 'skipped', 'talk' => 'skipped', 'deck' => 'skipped', 'calendar' => 'skipped'];
        $errors = [];
        $run = static function (string $step) use ($steps, &$order, &$errors): ?string {
            if (!isset($steps[$step])) {
                return 'skipped';
            }
            $order[] = $step;
            try {
                return $steps[$step]();
            } catch (\Throwable $e) {
                $errors[$step] = $e->getMessage();
                return null;
            }
        };

        if ($run('pin') === null) {
            return ['pinned' => false, 'order' => $order, 'result' => $result, 'errors' => $errors];
        }
        foreach (self::RENAME_STEPS as $step) {
            if ($step === 'pin') {
                continue;
            }
            $r = $run($step);
            $result[$step] = $r ?? 'error';
            if ($step === 'collective' && $r === null) {
                break;
            }
        }
        return ['pinned' => true, 'order' => $order, 'result' => $result, 'errors' => $errors];
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Membership of the configured global-admin group (app config `projecthub`
 * `admin_group`, default org-admins) or the retired legacy group makes a
 * global admin. The configured group is also attached to every project's
 * folder, circle, Talk room, Deck board and calendar.
 *
 * Pure (no Nextcloud classes) so the test harnesses can load it; the app
 * boot calls configure() with the stored admin group.
 */
final class GlobalAdmins {
    /** Default global-admin group when app config `admin_group` is unset. */
    public const DEFAULT_GROUP = 'org-admins';
    /** Retired name; drops out once the legacy group is deleted. */
    public const LEGACY_GROUP = 'legacy-superadmin';
    private static ?string $configuredGroup = null;

    /** Set the live admin group (empty falls back to the default). */
    public static function configure(string $group): void {
        $group = trim($group);
        self::$configuredGroup = $group !== '' ? $group : null;
    }

    /** The group to attach and grant. */
    public static function group(): string {
        return self::$configuredGroup ?? self::DEFAULT_GROUP;
    }

    /** Membership of any of these makes a global admin. @return list<string> */
    public static function groups(): array {
        return array_values(array_unique([self::group(), self::LEGACY_GROUP]));
    }

    /** @param list<string> $callerGroups */
    public static function isMember(array $callerGroups): bool {
        return array_intersect(self::groups(), $callerGroups) !== [];
    }

    /** @param callable(string, string): bool $isInGroup */
    public static function isMemberVia(string $uid, callable $isInGroup): bool {
        foreach (self::groups() as $g) {
            if ($isInGroup($uid, $g) === true) {
                return true;
            }
        }
        return false;
    }

    /**
     * Groups attached to a project, minus the global-admin attachment. legacy-superadmin is always
     * dropped. org-admins is dropped when the project has another proj-* group (it is there only
     * to let the global admins in) and kept when it is the only one (the Admin project itself).
     *
     * @param list<string> $groups
     * @return list<string>
     */
    public static function projectScope(array $groups): array {
        $groups = array_values(array_filter($groups, static fn ($g): bool => $g !== self::LEGACY_GROUP));
        $others = array_filter($groups, static fn ($g): bool => is_string($g) && $g !== self::group() && self::isProjectGroup($g));
        if ($others === []) {
            return $groups;
        }
        return array_values(array_filter($groups, static fn ($g): bool => $g !== self::group()));
    }

    /**
     * The one proj-* group a project's members are managed through: the alphabetically first
     * project group that is not a global-admin group, else org-admins (the Admin project), else null.
     *
     * @param list<mixed> $groupIds
     */
    public static function pickProjectGroup(array $groupIds): ?string {
        $cands = array_values(array_filter(
            $groupIds,
            static fn ($g): bool => is_string($g) && self::isProjectGroup($g) && !in_array($g, self::groups(), true),
        ));
        sort($cands);
        if ($cands !== []) {
            return $cands[0];
        }
        return in_array(self::group(), $groupIds, true) ? self::group() : null;
    }

    public static function isProjectGroup(string $g): bool {
        return preg_match('/^proj-[a-z0-9][a-z0-9-]*$/', $g) === 1;
    }
}

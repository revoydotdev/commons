<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Project tier model, as ProjectHub sees it. Pure; no Nextcloud dependencies.
 *
 * Tiers, highest first:
 *   admin    Nextcloud admin or a global admin (GlobalAdmins: org-admins). Everything.
 *   chair    chair-<slug> AND tier-active-<slug> (the portal keeps "chair implies
 *            active" as an lldap invariant, so a chair carries both groups; one
 *            who has drifted counts as an observer here and in Talk). Active
 *            rights plus starting calls and Add New Members.
 *   active   tier-active-<slug>. Contributes: group folder, Deck, calendar,
 *            Message Board, Talk chat.
 *   observer any other project member. Read only.
 *
 * Group-folder bits for chair and active are the same: read|update|create|delete|
 * share (31). The infra scripts (project-tier-acls.sh) grant `read write share
 * delete`, and active members may share by owner decision.
 *
 * What chairs additionally get is in ACTIONS. Managing the roster and promoting or
 * demoting tiers stay with the Operations console.
 */
final class WorkingGroupRolePolicy {

    public const ROLE_CHAIR = 'chair';
    public const ROLE_ACTIVE = 'active';

    public const TIER_ADMIN = 'admin';
    public const TIER_CHAIR = 'chair';
    public const TIER_ACTIVE = 'active';
    public const TIER_OBSERVER = 'observer';

    public const ACTION_ADD_MEMBERS = 'add_members';
    public const ACTION_START_CALL = 'start_call';

    /** groupfolders ACL bits. */
    public const PERM_READ = 1;
    public const PERM_UPDATE = 2;
    public const PERM_CREATE = 4;
    public const PERM_DELETE = 8;
    public const PERM_SHARE = 16;

    /** @var array<string, list<string>> */
    private const ACTIONS = [
        self::ROLE_CHAIR => [self::ACTION_ADD_MEMBERS, self::ACTION_START_CALL],
        self::ROLE_ACTIVE => [],
    ];

    /** "proj-foo" -> "chair-foo"; null for anything that is not a plain project group. */
    public static function chairGroup(?string $projGroup): ?string {
        if ($projGroup === null || preg_match('/^proj-([a-z0-9][a-z0-9-]*)$/', $projGroup, $m) !== 1 || $projGroup === GlobalAdmins::LEGACY_GROUP) {
            return null;
        }
        return 'chair-' . $m[1];
    }

    /** "proj-foo" -> "tier-active-foo"; null for anything that is not a plain project group. */
    public static function activeGroup(?string $projGroup): ?string {
        $chair = self::chairGroup($projGroup);
        return $chair === null ? null : 'tier-active-' . substr($chair, strlen('chair-'));
    }

    public static function can(string $role, string $action): bool {
        return in_array($action, self::ACTIONS[$role] ?? [], true);
    }

    /** ACL bits a role gets on its group folder (same for chair and active). */
    public static function folderPermissions(string $role): int {
        return isset(self::ACTIONS[$role])
            ? self::PERM_READ | self::PERM_UPDATE | self::PERM_CREATE | self::PERM_DELETE | self::PERM_SHARE
            : 0;
    }

    /**
     * The caller's tier for one project, from a single group-id list.
     *
     * @param list<string> $callerGroups every group id of the caller
     * @return string one of the TIER_* constants
     */
    public static function tierFor(bool $isGlobalAdmin, array $callerGroups, ?string $projGroup): string {
        if ($isGlobalAdmin || GlobalAdmins::isMember($callerGroups)) {
            return self::TIER_ADMIN;
        }
        return self::memberTier($callerGroups, $projGroup);
    }

    /**
     * The tier the caller holds as a member of the project, ignoring global-admin status.
     *
     * @param list<string> $callerGroups
     */
    public static function memberTier(array $callerGroups, ?string $projGroup): string {
        if (self::isEffectiveChair($callerGroups, $projGroup)) {
            return self::TIER_CHAIR;
        }
        $active = self::activeGroup($projGroup);
        return $active !== null && in_array($active, $callerGroups, true)
            ? self::TIER_ACTIVE
            : self::TIER_OBSERVER;
    }

    /**
     * chair-<slug> AND tier-active-<slug> AND the project group itself. Ignores admin
     * status on purpose: admins are handled separately by every caller.
     *
     * @param list<string> $callerGroups
     */
    public static function isEffectiveChair(array $callerGroups, ?string $projGroup): bool {
        $chair = self::chairGroup($projGroup);
        $active = self::activeGroup($projGroup);
        return $chair !== null && $active !== null
            && in_array($chair, $callerGroups, true)
            && in_array($active, $callerGroups, true)
            && in_array((string)$projGroup, $callerGroups, true);
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IGroupManager;
use OCP\IUserManager;
use Psr\Log\LoggerInterface;

/**
 * A person's tier in one project, for email preferences (spec §2.6), resolved at
 * evaluation time from the lldap-mirrored groups:
 *   admin     Nextcloud admin or a global admin (org-admins)
 *   chair     chair-<slug> + tier-active-<slug> + proj-<slug> (WorkingGroupRolePolicy)
 *   active    tier-active-<slug> + proj-<slug>
 *   observer  proj-<slug>
 *   none      anything else, including a project with no proj-* group
 *
 * Every non-admin tier requires the project group itself, so removal from the project
 * silences it even if a stale tier-active-* membership lingers. Group ids are memoised
 * per uid for the request; a digest run resolves many projects for one person.
 */
class ProjectTierResolver {

    /** @var array<string, list<string>> */
    private array $groupIds = [];
    /** @var array<int, ?string> */
    private array $projGroups = [];

    public function __construct(
        private IGroupManager $groups,
        private IUserManager $users,
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
    ) {
    }

    /** @return array{tier:string, baseTier:string} baseTier = the tier without admin rights */
    public function resolve(string $uid, int $collectiveId): array {
        $ids = $this->groupIdsFor($uid);
        $isAdmin = $ids !== null && (in_array('admin', $ids, true) || $this->groups->isAdmin($uid));
        return self::fromGroups($isAdmin, $ids ?? [], $this->projGroupFor($collectiveId));
    }

    public function tierFor(string $uid, int $collectiveId): string {
        return $this->resolve($uid, $collectiveId)['tier'];
    }

    /**
     * Pure part, shared with the test harness.
     *
     * @param list<string> $callerGroups
     * @return array{tier:string, baseTier:string}
     */
    public static function fromGroups(bool $isGlobalAdmin, array $callerGroups, ?string $projGroup): array {
        $base = EmailPreferencePolicy::TIER_NONE;
        if ($projGroup !== null && in_array($projGroup, $callerGroups, true)) {
            // The tier the caller holds as a member, ignoring global-admin status.
            $base = WorkingGroupRolePolicy::memberTier($callerGroups, $projGroup);
        }
        $admin = $isGlobalAdmin || GlobalAdmins::isMember($callerGroups);
        return ['tier' => $admin ? EmailPreferencePolicy::TIER_ADMIN : $base, 'baseTier' => $base];
    }

    /** @return ?list<string> null when the user does not exist */
    private function groupIdsFor(string $uid): ?array {
        if (!array_key_exists($uid, $this->groupIds)) {
            $user = $this->users->get($uid);
            $this->groupIds[$uid] = $user === null ? null : array_values($this->groups->getUserGroupIds($user));
        }
        return $this->groupIds[$uid];
    }

    private function projGroupFor(int $collectiveId): ?string {
        if (!array_key_exists($collectiveId, $this->projGroups)) {
            try {
                $this->projGroups[$collectiveId] = MembersService::pickGroup($this->resolver->groupsFor($collectiveId));
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: project group lookup failed: ' . $e->getMessage(), ['exception' => $e]);
                $this->projGroups[$collectiveId] = null;
            }
        }
        return $this->projGroups[$collectiveId];
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\CollectivesAdapter;
use OCA\ProjectHub\Service\MembersException;
use OCA\ProjectHub\Service\MembersService;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;

/**
 * Member management for a project, enforced here, not just by hiding the button.
 * Roster and removal: Nextcloud admins only. Searching and adding observers (candidates,
 * add): Nextcloud admins and the project's effective chairs; the portal re-verifies a chair.
 */
class MembersController extends Controller {

    public function __construct(
        string $appName,
        IRequest $request,
        private MembersService $members,
        private ProjectAccessService $access,
        private CollectivesAdapter $collectives,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function candidates(int $id, string $q = ''): DataResponse {
        $gate = $this->gate($id, true);
        if ($gate instanceof DataResponse) {
            return $gate;
        }
        return new DataResponse([
            'group' => $gate,
            'users' => $this->members->candidates($gate, $q),
        ]);
    }

    /** @param list<string> $uids */
    #[NoAdminRequired]
    public function add(int $id, array $uids = []): DataResponse {
        $gate = $this->gate($id, true);
        if ($gate instanceof DataResponse) {
            return $gate;
        }
        try {
            $results = $this->members->add(
                (string)$this->userId,
                $gate,
                $uids,
                $this->members->isAdmin($this->userId) ? 'admin' : 'chair',
            );
        } catch (MembersException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
        }
        $synced = false;
        foreach ($results as $r) {
            if (($r['ok'] ?? false) === true && ($r['added'] ?? false) === true) {
                $synced = $this->members->syncNow($gate);
                break;
            }
        }
        $list = $this->collectives->members((string)$this->userId, $id, CollectivesAdapter::MEMBER_CAP);
        $shown = array_column($list['members'], 'uid');
        $pending = [];
        foreach ($results as $r) {
            if (($r['ok'] ?? false) === true && !in_array($r['uid'], $shown, true) && $list['total'] <= count($shown)) {
                $pending[] = $r['uid'];
            }
        }
        return new DataResponse([
            'results' => $results,
            'members' => $list['members'],
            'memberTotal' => $list['total'],
            // Fresh Active / Observers rows; only admins and chairs get past gate().
            'tiers' => $this->members->tierRoster($gate, true),
            'synced' => $synced,
            // Added in lldap but not yet in the Nextcloud member list (user_ldap sync lag).
            'pending' => $pending,
        ]);
    }

    #[NoAdminRequired]
    public function roster(int $id): DataResponse {
        $gate = $this->gate($id);
        if ($gate instanceof DataResponse) {
            return $gate;
        }
        return new DataResponse([
            'group' => $gate,
            'members' => $this->members->groupMembers($gate),
            'self' => $this->userId,
        ]);
    }

    /** @param list<string> $uids */
    #[NoAdminRequired]
    public function remove(int $id, array $uids = []): DataResponse {
        $gate = $this->gate($id);
        if ($gate instanceof DataResponse) {
            return $gate;
        }
        try {
            $results = $this->members->remove((string)$this->userId, $gate, $uids);
        } catch (MembersException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
        }
        $synced = false;
        foreach ($results as $r) {
            if (($r['ok'] ?? false) === true && ($r['removed'] ?? false) === true) {
                $synced = $this->members->syncNow($gate);
                break;
            }
        }
        $list = $this->collectives->members((string)$this->userId, $id, CollectivesAdapter::MEMBER_CAP);
        return new DataResponse([
            'results' => $results,
            'members' => $this->members->groupMembers($gate),
            'headerMembers' => $list['members'],
            'memberTotal' => $list['total'],
            // Fresh Active / Observers rows; only admins and chairs get past gate().
            'tiers' => $this->members->tierRoster($gate, true),
            'synced' => $synced,
        ]);
    }

    /** Resolves the managed group, or returns the error response. */
    private function gate(int $id, bool $allowChair = false): string|DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        $isAdmin = $this->members->isAdmin($uid);
        if (!$isAdmin && !$allowChair) {
            return new DataResponse(['error' => 'Forbidden'], Http::STATUS_FORBIDDEN);
        }
        try {
            $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        $group = $this->members->groupFor($id);
        if (!$isAdmin && !$this->members->isEffectiveChair($uid, $group)) {
            return new DataResponse(['error' => 'Forbidden'], Http::STATUS_FORBIDDEN);
        }
        if ($group === null) {
            return new DataResponse(['error' => 'This project has no manageable group.'], Http::STATUS_CONFLICT);
        }
        return $group;
    }
}

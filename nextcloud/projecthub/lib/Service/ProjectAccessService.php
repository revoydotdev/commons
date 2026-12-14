<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Single gate for every project action. Controllers must call requireMember()
 * before touching any project data.
 */
class ProjectAccessService {

    public function __construct(
        private CollectivesAdapter $collectives,
    ) {
    }

    /**
     * @return array{id:int, name:string, slug:string, emoji:string}
     * @throws NotMemberException when the user is not a member or the collective is unknown
     */
    public function requireMember(string $uid, int $id): array {
        $collective = $this->collectives->findForUser($uid, $id);
        if ($collective === null) {
            throw new NotMemberException('not a member of collective ' . $id);
        }
        return $collective;
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IURLGenerator;
use OCP\IGroupManager;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * The ONLY place in projecthub that touches Collectives internal APIs
 * (OCA\Collectives\Service\*). Everything else goes through this adapter, so a
 * Collectives upgrade that moves an internal class breaks one file.
 *
 * Internal classes are resolved lazily through Server::get() inside try/catch:
 * if Collectives is disabled or its API changed, the lookups return null/empty
 * instead of fataling the request.
 *
 * Sources (collectives 4.4.2):
 *   CollectiveService::getCollectives(string $uid)  - the caller's own list
 *   CircleHelper::getCircle(string $circleId, ?string $uid, bool $super)
 *   Circles Circle::getMembers(int $limit)          - 0 means no limit
 */
class CollectivesAdapter {

    /** Returned members are capped; total is always the full count. */
    public const MEMBER_CAP = 12;

    /**
     * The caller's Collective objects, per uid, for the rest of this request. Nextcloud's DI shares
     * one adapter per request, so this is a per-request cache. Nothing in projecthub creates,
     * renames, deletes or joins a collective and then reads through this adapter in the same
     * request (GroupAdminService and GroupOptionsService call CollectiveService directly), so no
     * invalidation is needed; forget() exists for a future caller that does.
     *
     * @var array<string, list<object>>
     */
    private array $collectiveCache = [];

    public function __construct(
        private IUserManager $userManager,
        private IGroupManager $groups,
        private ResourceResolver $resolver,
        private IURLGenerator $urlGenerator,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * @return list<object> Collective entities of $uid; throws (and caches nothing) on failure
     */
    private function collectivesFor(string $uid): array {
        if (!isset($this->collectiveCache[$uid])) {
            $service = Server::get(\OCA\Collectives\Service\CollectiveService::class);
            $this->collectiveCache[$uid] = array_values((array)$service->getCollectives($uid));
        }
        return $this->collectiveCache[$uid];
    }

    /** Drop the memoised collectives of $uid (all users when null) after a mutation. */
    public function forget(?string $uid = null): void {
        if ($uid === null) {
            $this->collectiveCache = [];
        } else {
            unset($this->collectiveCache[$uid]);
        }
    }

    /**
     * @return array{id:int, name:string, slug:string, emoji:string}|null
     *         null unless $id is in $uid's own collectives list
     */
    public function findForUser(string $uid, int $id): ?array {
        try {
            foreach ($this->collectivesFor($uid) as $c) {
                if ((int)$c->getId() === $id) {
                    return [
                        'id' => (int)$c->getId(),
                        'name' => (string)$c->getName(),
                        'slug' => (string)($c->getSlug() ?? ''),
                        'emoji' => (string)($c->getEmoji() ?? ''),
                    ];
                }
            }
            return null;
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: collectives lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return null;
        }
    }

    /**
     * The caller's own collectives (the same list findForUser() searches).
     *
     * @return list<array{id:int, name:string, slug:string, emoji:string}>
     */
    public function listForUser(string $uid): array {
        try {
            $out = [];
            foreach ($this->collectivesFor($uid) as $c) {
                $out[] = [
                    'id' => (int)$c->getId(),
                    'name' => (string)$c->getName(),
                    'slug' => (string)($c->getSlug() ?? ''),
                    'emoji' => (string)($c->getEmoji() ?? ''),
                ];
            }
            return $out;
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: collectives list failed: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }
    }

    /**
     * Members of a collective: its circle's users plus the enabled users of the
     * project group. Not tier-filtered (observers are members). The caller must already have passed
     * findForUser() for $id; $uid is needed to resolve the collective's circle
     * through the caller's own collectives list.
     *
     * @return array{members:list<array{uid:string, displayName:string}>, total:int}
     */
    public function members(string $uid, int $id, int $cap = self::MEMBER_CAP): array {
        $empty = ['members' => [], 'total' => 0];
        try {
            $circleId = null;
            foreach ($this->collectivesFor($uid) as $c) {
                if ((int)$c->getId() === $id) {
                    $circleId = (string)$c->getCircleId();
                    break;
                }
            }
            if ($circleId === null || $circleId === '') {
                return $empty;
            }

            $helper = Server::get(\OCA\Collectives\Service\CircleHelper::class);
            $circle = $helper->getCircle($circleId, null, true);
            $projectGroup = MembersService::pickGroup($this->resolver->groupsFor($id));
            $circleUsers = [];
            foreach ($circle->getMembers(0) as $m) {
                if ($m->getUserType() !== \OCA\Circles\Model\Member::TYPE_USER) {
                    continue;
                }
                $memberUid = (string)$m->getUserId();
                $circleUsers[$memberUid] = true;
            }

            // The project group is the membership source of truth. Its LDAP
            // members can exist before Circles has mirrored them into this
            // collective (often before their first Nextcloud login).
            $userMembers = $circleUsers;
            if ($projectGroup !== null) {
                $group = $this->groups->get($projectGroup);
                foreach ($group?->getUsers() ?? [] as $user) {
                    if ($user instanceof IUser && $user->isEnabled()) {
                        $userMembers[$user->getUID()] = true;
                    }
                }
            }
            $userMembers = array_keys($userMembers);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: collective members lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return $empty;
        }

        $list = [];
        foreach (array_slice($userMembers, 0, $cap) as $memberUid) {
            $user = $this->userManager->get($memberUid);
            $list[] = [
                'uid' => $memberUid,
                'displayName' => $user !== null ? $user->getDisplayName() : $memberUid,
            ];
        }
        return ['members' => $list, 'total' => count($userMembers)];
    }

    /**
     * Most recently modified pages of a collective, newest first. Trashed pages
     * are not returned by PageService::findAll(); hidden folders such as
     * .attachments are skipped there too and re-checked here. The landing page
     * is left out. URLs are built exactly like Collectives' own search provider:
     * index route + PageService::getPageLink().
     *
     * @return list<array{title:string, emoji:string, url:string, ts:int}>
     */
    public function recentPages(string $uid, int $id, int $limit = 5): array {
        try {
            $collective = null;
            foreach ($this->collectivesFor($uid) as $c) {
                if ((int)$c->getId() === $id) {
                    $collective = $c;
                    break;
                }
            }
            if ($collective === null) {
                return [];
            }
            $pageService = Server::get(\OCA\Collectives\Service\PageService::class);
            $pages = $pageService->findAll($id, $uid);
            $base = $this->urlGenerator->linkToRouteAbsolute('collectives.start.index');
            $rows = [];
            foreach ($pages as $page) {
                $segments = explode('/', trim($page->getFilePath(), '/'));
                $isLanding = $page->getFileName() === 'Readme.md' && trim($page->getFilePath(), '/') === '';
                if ($isLanding || in_array('.attachments', $segments, true)) {
                    continue;
                }
                $rows[] = [
                    'title' => $page->getTitle(),
                    'emoji' => (string)($page->getEmoji() ?? ''),
                    'url' => $base . $pageService->getPageLink($collective->getUrlPath(), $page),
                    'ts' => $page->getTimestamp(),
                ];
            }
            usort($rows, static fn(array $a, array $b): int => $b['ts'] <=> $a['ts']);
            return array_slice($rows, 0, $limit);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: recent pages lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }
    }
}

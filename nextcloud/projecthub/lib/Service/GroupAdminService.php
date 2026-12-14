<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;
use OCP\IGroupManager;
use Psr\Log\LoggerInterface;

/**
 * Global-admin group management: categories as data, per-group category, and
 * a coherent rename across Collective, groupfolder, Talk, Deck and calendar.
 *
 * "Admin" is membership of the lldap group org-admins, not Nextcloud's
 * broader admin group.
 */
class GroupAdminService {

    public function __construct(
        private IConfig $config,
        private IGroupManager $groupManager,
        private ResourceResolver $resolver,
        private CategoryService $categories,
        private LoggerInterface $logger,
    ) {
    }

    public function isAdmin(?string $uid): bool {
        return GroupAdminPolicy::canManage($uid, fn(string $u, string $g): bool => $this->groupManager->isInGroup($u, $g));
    }

    /**
     * Every live collective the admin sees (archived included, marked).
     *
     * @return list<array{id:int,name:string,category:string,archived:bool}>
     */
    public function listGroups(string $uid): array {
        try {
            $service = \OC::$server->get(\OCA\Collectives\Service\CollectiveService::class);
            $collectives = $service->getCollectives($uid);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: manage groups: failed to load collectives: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }
        $archived = \OCA\ProjectHub\Controller\HomeController::parseIdList($this->config->getAppValue('projecthub', 'archived_projects', ''));
        $keys = $this->categories->keys();
        $out = [];
        foreach ($collectives as $c) {
            $id = (int)$c->getId();
            $name = (string)$c->getName();
            $out[] = [
                'id' => $id,
                'name' => $name,
                'category' => GroupAdminPolicy::categoryFor($name, $this->categories->overrideFor($id), $keys),
                'archived' => in_array($id, $archived, true),
            ];
        }
        return $out;
    }

    /**
     * The groups Manage groups shows: listGroups() without archived ones.
     *
     * @return list<array{id:int,name:string,category:string,archived:bool}>
     */
    public function listVisibleGroups(string $uid): array {
        return array_values(array_filter($this->listGroups($uid), static fn(array $g): bool => !$g['archived']));
    }

    /** @return array{id:int,name:string,category:string,archived:bool}|null */
    public function getGroup(string $uid, int $id): ?array {
        foreach ($this->listGroups($uid) as $g) {
            if ($g['id'] === $id) {
                return $g;
            }
        }
        return null;
    }

    /**
     * @param array{name?:string,category?:string} $changes validated
     * @return array{group:array,renamed:?array}
     */
    public function updateGroup(string $uid, int $id, array $changes): array {
        $group = $this->getGroup($uid, $id);
        if ($group === null) {
            throw new GroupAdminException('not_found', 404);
        }
        $renamed = null;
        if (isset($changes['name']) && $changes['name'] !== $group['name']) {
            foreach ($this->listGroups($uid) as $other) {
                if ($other['id'] !== $id && mb_strtolower($other['name']) === mb_strtolower($changes['name'])) {
                    throw new GroupAdminException('name_taken', 409);
                }
            }
            $renamed = $this->rename($id, $group['name'], $changes['name']);
        }
        if (isset($changes['category'])) {
            $this->config->setAppValue('projecthub', 'category.' . $id, $changes['category']);
        }
        return ['group' => $this->getGroup($uid, $id) ?? $group, 'renamed' => $renamed];
    }

    /** @return list<array{key:string,label:string}> */
    public function createCategory(string $label): array {
        $all = $this->categories->all();
        if (GroupAdminPolicy::labelTaken($all, $label)) {
            throw new GroupAdminException('label_taken', 409);
        }
        $all[] = ['key' => GroupAdminPolicy::uniqueKey($label, GroupAdminPolicy::keys($all)), 'label' => $label];
        $this->categories->save($all);
        return $all;
    }

    /** @return list<array{key:string,label:string}> */
    public function renameCategory(string $key, string $label): array {
        $all = $this->categories->all();
        $found = false;
        foreach ($all as $i => $c) {
            if ($c['key'] === $key) {
                $found = true;
                if (GroupAdminPolicy::labelTaken($all, $label, $key)) {
                    throw new GroupAdminException('label_taken', 409);
                }
                $all[$i]['label'] = $label;
            }
        }
        if (!$found) {
            throw new GroupAdminException('not_found', 404);
        }
        $this->categories->save($all);
        return $all;
    }

    /** @return list<array{key:string,label:string}> */
    public function deleteCategory(string $uid, string $key): array {
        $all = $this->categories->all();
        if (!in_array($key, GroupAdminPolicy::keys($all), true)) {
            throw new GroupAdminException('not_found', 404);
        }
        $blocker = GroupAdminPolicy::deleteBlocker($key, $this->listGroups($uid));
        if ($blocker !== null) {
            throw new GroupAdminException($blocker, 409);
        }
        $all = array_values(array_filter($all, static fn(array $c): bool => $c['key'] !== $key));
        $this->categories->save($all);
        return $all;
    }

    /**
     * Pin the resolved resources, then rename each system. The lldap group id
     * is never touched.
     *
     * @return array{collective:string,groupfolder:string,talk:string,deck:string,calendar:string}
     */
    private function rename(int $id, string $old, string $new): array {
        $t = GroupAdminPolicy::renameTargets($new);
        $pins = [];
        $outcome = GroupAdminPolicy::runRename([
            'pin' => function () use ($id, $old, &$pins): string {
                $pins = $this->pin($id, $old);
                return 'ok';
            },
            'collective' => fn(): string => $this->renameCollective($id, $t['collective']),
            'groupfolder' => function () use (&$pins, $t): string {
                if (!isset($pins['groupFolderId'])) {
                    return 'skipped';
                }
                \OC::$server->get(\OCA\GroupFolders\Folder\FolderManager::class)->renameFolder($pins['groupFolderId'], $t['groupfolder']);
                return 'ok';
            },
            'talk' => function () use (&$pins, $t): string {
                if (!isset($pins['talkToken'])) {
                    return 'skipped';
                }
                $room = \OC::$server->get(\OCA\Talk\Manager::class)->getRoomByToken($pins['talkToken']);
                \OC::$server->get(\OCA\Talk\Service\RoomService::class)->setName($room, $t['talk']);
                return 'ok';
            },
            'deck' => function () use (&$pins, $t): string {
                if (!isset($pins['deckBoardId'])) {
                    return 'skipped';
                }
                $mapper = \OC::$server->get(\OCA\Deck\Db\BoardMapper::class);
                $board = $mapper->find($pins['deckBoardId']);
                $board->setTitle($t['deck']);
                $mapper->update($board);
                return 'ok';
            },
            'calendar' => function () use ($id, &$pins, $t): string {
                if (!isset($pins['calendarUri'])) {
                    return 'skipped';
                }
                $calId = $this->resolver->calendarIdForUri($pins['calendarUri'], $id);
                if ($calId === null) {
                    return 'skipped';
                }
                $patch = new \Sabre\DAV\PropPatch(['{DAV:}displayname' => $t['calendar']]);
                \OC::$server->get(\OCA\DAV\CalDAV\CalDavBackend::class)->updateCalendar($calId, $patch);
                $patch->commit();
                return 'ok';
            },
        ]);
        foreach ($outcome['errors'] as $step => $message) {
            $this->logger->error("projecthub: rename of collective $id ($step) failed: $message");
        }
        if (!$outcome['pinned']) {
            throw new GroupAdminException('pin_failed', 500);
        }
        return $outcome['result'];
    }

    /**
     * Fix the currently-resolved ids into the resolver override so lookups
     * survive a partial rename. Existing pins win. Verified by reading back.
     *
     * @return array{deckBoardId?:int,talkToken?:string,calendarUri?:string,groupFolderId?:int}
     */
    private function pin(int $id, string $name): array {
        $pins = $this->resolver->override($id);
        $resolved = $this->resolver->resolve(['id' => $id, 'name' => $name]);
        foreach (['deckBoardId', 'talkToken', 'calendarUri'] as $k) {
            if (!isset($pins[$k]) && ($resolved[$k] ?? null) !== null) {
                $pins[$k] = $resolved[$k];
            }
        }
        if (!isset($pins['groupFolderId'])) {
            $fid = $this->resolver->groupFolderId($name);
            if ($fid !== null) {
                $pins['groupFolderId'] = $fid;
            }
        }
        $this->resolver->saveOverride($id, $pins);
        $stored = $this->resolver->override($id);
        ksort($stored);
        ksort($pins);
        if ($stored !== $pins) {
            throw new \RuntimeException('resource pins did not persist');
        }
        return $pins;
    }

    /** Circle name (what Collectives reads as the name) and slug. */
    private function renameCollective(int $id, string $name): string {
        $mapper = \OC::$server->get(\OCA\Collectives\Db\CollectiveMapper::class);
        $collective = $mapper->findByIdAndUser($id, null);
        if ($collective === null) {
            throw new \RuntimeException('collective not found');
        }
        $manager = \OC::$server->get(\OCA\Circles\CirclesManager::class);
        // Emulates the circle owner as initiator, as `occ circles:manage:edit` does.
        $manager->startOccSession('', \OCA\Circles\Model\Member::TYPE_SINGLE, $collective->getCircleId());
        try {
            \OC::$server->get(\OCA\Circles\Service\CircleService::class)->updateName($collective->getCircleId(), $name);
        } finally {
            $manager->stopSession();
        }
        $collective->setSlug(\OC::$server->get(\OCA\Collectives\Service\SlugService::class)->generateSlug($name));
        $mapper->update($collective);
        return 'ok';
    }
}

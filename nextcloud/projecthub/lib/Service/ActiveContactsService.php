<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCA\DAV\CardDAV\AddressBook;
use OCA\DAV\CardDAV\CardDavBackend;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IGroupManager;
use OCP\IUserManager;
use OCP\L10N\IFactory;
use Psr\Log\LoggerInterface;
use Sabre\DAV\PropPatch;

/**
 * Keeps one read-only CardDAV address book per project group, holding only that group's
 * active members (tier-active-<slug>), visible to those members and to org-admins.
 * Books are owned by the service user in app config projecthub/contacts_owner.
 *
 * Every write is skipped when the book already matches, so an hourly run is cheap.
 * Pure rules (vCards, diffs, share plans) live in ActiveContactsPolicy.
 */
class ActiveContactsService {

    /** Global admin rows for the syncAll() run in progress; null outside it. */
    private ?array $adminRowsForRun = null;

    public function __construct(
        private CardDavBackend $backend,
        private IUserManager $users,
        private IGroupManager $groups,
        private IDBConnection $db,
        private IConfig $config,
        private IFactory $l10nFactory,
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * Sync every project group that has a collective, then remove ph-active-* books that no
     * longer belong to one.
     *
     * @return array{owner:string, ownerExists:bool, groups:list<array<string, mixed>>, removed:list<string>}
     */
    public function syncAll(bool $dryRun = false): array {
        $owner = $this->owner();
        if (!$this->users->userExists($owner)) {
            $this->logger->warning('projecthub: contacts owner "' . $owner . '" does not exist; active-member address books not synced');
            return ['owner' => $owner, 'ownerExists' => false, 'groups' => [], 'removed' => []];
        }

        $reports = [];
        $wanted = [];
        $collectives = $this->collectiveMap();
        // The global admins are read once for the whole run, not once per project group.
        $this->adminRowsForRun = MembersService::globalAdminRows($this->groups);
        try {
            foreach (array_keys($collectives) as $projGroup) {
                $slug = ActiveContactsPolicy::slugFor($projGroup);
                if ($slug === null) {
                    continue;
                }
                $wanted[$slug] = true;
                $reports[] = $this->syncGroup($projGroup, $dryRun, $collectives);
            }
        } finally {
            $this->adminRowsForRun = null;
        }

        $removed = [];
        foreach ($this->backend->getAddressBooksForUser(ActiveContactsPolicy::ownerPrincipal($owner)) as $row) {
            $uri = (string)($row['uri'] ?? '');
            $slug = ActiveContactsPolicy::slugFromBookUri($uri);
            if ($slug === null || isset($wanted[$slug])) {
                continue;
            }
            $removed[] = $uri;
            if (!$dryRun) {
                $this->backend->deleteAddressBook((int)$row['id']);
                $this->logger->info('projecthub: removed active-member address book ' . $uri . ' (group no longer has a collective)');
            }
        }

        return ['owner' => $owner, 'ownerExists' => true, 'groups' => $reports, 'removed' => $removed];
    }

    /**
     * Sync one project group ("proj-<slug>"). A group without a collective gets its book removed.
     *
     * @return array<string, mixed> status is one of: invalid, owner-missing, no-collective,
     *         removed, created, updated, unchanged; with dryRun the status is prefixed "dry-run:"
     */
    public function syncGroup(string $projGroup, bool $dryRun = false, ?array $collectives = null): array {
        $slug = ActiveContactsPolicy::slugFor($projGroup);
        if ($slug === null) {
            return ['group' => $projGroup, 'status' => 'invalid'];
        }
        $owner = $this->owner();
        if (!$this->users->userExists($owner)) {
            $this->logger->warning('projecthub: contacts owner "' . $owner . '" does not exist; active-member address books not synced');
            return ['group' => $projGroup, 'status' => 'owner-missing'];
        }
        $uri = ActiveContactsPolicy::bookUri($slug);
        $prefix = $dryRun ? 'dry-run:' : '';
        $book = $this->findBook($owner, $uri);

        $collectives ??= $this->collectiveMap();
        if (!isset($collectives[$projGroup])) {
            $status = 'no-collective';
            if ($book !== null) {
                if (!$dryRun) {
                    $this->backend->deleteAddressBook((int)$book['id']);
                }
                $status = 'removed';
            }
            return ['group' => $projGroup, 'book' => $uri, 'status' => $prefix . $status];
        }

        $report = ['group' => $projGroup, 'book' => $uri, 'displayName' => ActiveContactsPolicy::bookDisplayName($collectives[$projGroup])];
        $status = 'unchanged';
        $bookId = $book !== null ? (int)$book['id'] : null;

        if ($book === null) {
            $status = 'created';
            if (!$dryRun) {
                $bookId = (int)$this->backend->createAddressBook(
                    ActiveContactsPolicy::ownerPrincipal($owner),
                    $uri,
                    ['{DAV:}displayname' => $report['displayName']],
                );
            }
        } elseif (($book['{DAV:}displayname'] ?? $book['displayname'] ?? null) !== $report['displayName']) {
            $status = 'updated';
            if (!$dryRun) {
                $patch = new PropPatch(['{DAV:}displayname' => $report['displayName']]);
                $this->backend->updateAddressBook($bookId, $patch);
                $patch->commit();
            }
        }

        // Cards: desired from the active tier, existing from the book (none yet on create).
        $desired = ActiveContactsPolicy::desiredCards($this->activeMembers($projGroup));
        $existing = [];
        if ($bookId !== null && $book !== null) {
            foreach ($this->backend->getCards($bookId) as $card) {
                $existing[(string)$card['uri']] = (string)$card['carddata'];
            }
        }
        $diff = ActiveContactsPolicy::diffCards($desired, $existing);
        $report['cards'] = ['create' => count($diff['create']), 'update' => count($diff['update']), 'delete' => count($diff['delete'])];
        if ($diff['create'] !== [] || $diff['update'] !== [] || $diff['delete'] !== []) {
            if ($status === 'unchanged') {
                $status = 'updated';
            }
            if (!$dryRun && $bookId !== null) {
                foreach ($diff['create'] as $cardUri) {
                    $this->backend->createCard($bookId, $cardUri, $desired[$cardUri], false);
                }
                foreach ($diff['update'] as $cardUri) {
                    $this->backend->updateCard($bookId, $cardUri, $desired[$cardUri]);
                }
                foreach ($diff['delete'] as $cardUri) {
                    $this->backend->deleteCard($bookId, $cardUri);
                }
            }
        }

        // Shares: read-only to the active tier and org-admins, nobody else.
        $desiredPrincipals = ActiveContactsPolicy::readerPrincipals($slug);
        $existingShares = $bookId !== null && $book !== null ? $this->backend->getShares($bookId) : [];
        $plan = ActiveContactsPolicy::sharePlan($desiredPrincipals, $existingShares);
        $report['shares'] = ['add' => array_column($plan['add'], 'href'), 'remove' => $plan['remove']];
        if ($plan['add'] !== [] || $plan['remove'] !== []) {
            if ($status === 'unchanged') {
                $status = 'updated';
            }
            if (!$dryRun && $bookId !== null) {
                $book = $this->bookRow($bookId);
                if ($book !== null) {
                    $shareable = new AddressBook($this->backend, $book, $this->l10nFactory->get('dav'));
                    // Removals first: the backend applies "add" before "remove" within one call.
                    if ($plan['remove'] !== []) {
                        $this->backend->updateShares($shareable, [], $plan['remove']);
                    }
                    if ($plan['add'] !== []) {
                        $this->backend->updateShares($shareable, $plan['add'], []);
                    }
                }
            }
        }

        $report['status'] = $prefix . $status;
        if ($status !== 'unchanged' && !$dryRun) {
            $this->logger->info('projecthub: ' . $report['status'] . ' active-member address book ' . $uri);
        }
        return $report;
    }

    /** @return list<array{uid:string, displayName:string}> enabled members of tier-active-<slug> */
    private function activeMembers(string $projGroup): array {
        $active = WorkingGroupRolePolicy::activeGroup($projGroup);
        $group = $active === null ? null : $this->groups->get($active);
        if ($group === null) {
            return [];
        }
        $out = [];
        foreach ($group->getUsers() as $user) {
            if (!$user->isEnabled()) {
                continue;
            }
            $out[$user->getUID()] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
        }
        // Global admins are active in every project (owner, 2026-12-08).
        foreach (($this->adminRowsForRun ?? MembersService::globalAdminRows($this->groups)) as $row) {
            $out[$row['uid']] ??= $row;
        }
        return array_values($out);
    }

    /**
     * proj-<group> => collective name, for every project group with a collective (first id wins).
     *
     * @return array<string, string>
     */
    public function collectiveMap(): array {
        $qb = $this->db->getQueryBuilder();
        // The collective's name lives on its circle (oc_collectives has no name column).
        $qb->select('c.id', 'cc.display_name')
            ->from('collectives', 'c')
            ->innerJoin('c', 'circles_circle', 'cc', $qb->expr()->eq('cc.unique_id', 'c.circle_unique_id'))
            ->orderBy('c.id', 'ASC');
        $result = $qb->executeQuery();
        $rows = $result->fetchAll();
        $result->closeCursor();
        // Every collective's groups in one chunked query, not one query per collective.
        $groupsById = $this->resolver->groupsForMany(array_map(static fn (array $r): int => (int)$r['id'], $rows));
        $map = [];
        foreach ($rows as $row) {
            $groups = array_values(array_filter(
                $groupsById[(int)$row['id']] ?? [],
                static fn (string $g): bool => ActiveContactsPolicy::slugFor($g) !== null,
            ));
            $group = MembersService::pickGroup($groups);
            if ($group !== null && !isset($map[$group])) {
                $map[$group] = (string)$row['display_name'];
            }
        }
        return $map;
    }

    private function owner(): string {
        $owner = trim((string)$this->config->getAppValue('projecthub', 'contacts_owner', ActiveContactsPolicy::DEFAULT_OWNER));
        return $owner === '' ? ActiveContactsPolicy::DEFAULT_OWNER : $owner;
    }

    /** @return array<string, mixed>|null */
    private function findBook(string $owner, string $uri): ?array {
        $row = $this->backend->getAddressBooksByUri(ActiveContactsPolicy::ownerPrincipal($owner), $uri);
        return $row ?: null;
    }

    /** @return array<string, mixed>|null */
    private function bookRow(int $bookId): ?array {
        return $this->backend->getAddressBookById($bookId);
    }
}

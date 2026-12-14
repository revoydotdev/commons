<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\Http\Client\IClientService;
use OCP\IAppConfig;
use OCP\IGroupManager;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * Adds Nextcloud users to a project's lldap group. lldap is the source of truth and
 * Nextcloud's user_ldap is read-only, so the write goes to the portal over loopback
 * (POST /api/internal/projecthub/members, shared secret in app config). The body carries
 * actorRole ('admin' | 'chair'); the portal re-verifies a chair against lldap. Removal is
 * always sent as 'admin'.
 */
class MembersService {

    public const DEFAULT_PORTAL_URL = 'http://127.0.0.1:5000';
    private const MAX_RESULTS = 25;
    private const MAX_ADD = 50;
    private const MAX_CHAIRS = 20;
    private const MAX_ROW = 20;

    public function __construct(
        private ResourceResolver $resolver,
        private IUserManager $users,
        private IGroupManager $groups,
        private IAppConfig $appConfig,
        private IClientService $http,
        private LoggerInterface $logger,
    ) {
    }

    public function isAdmin(?string $uid): bool {
        // Global admins are org-admins (admin1, admin2, admin3; also user_ldap's
        // ldapAdminGroup since 2026-12-02) plus the break-glass `admin` account. Both may manage members.
        return $uid !== null && ($this->groups->isAdmin($uid)
            || GlobalAdmins::isMemberVia($uid, fn (string $u, string $g): bool => $this->groups->isInGroup($u, $g)));
    }

    /**
     * Effective chair of a project: in chair-<slug> AND tier-active-<slug> AND the
     * project group itself. A chair who has drifted out of the active tier (or the
     * project) has no chair rights, matching Talk's policy.
     */
    public function isEffectiveChair(string $uid, ?string $projGroup): bool {
        $user = $this->users->get($uid);
        if ($user === null || WorkingGroupRolePolicy::chairGroup($projGroup) === null) {
            return false;
        }
        return WorkingGroupRolePolicy::isEffectiveChair(
            array_values($this->groups->getUserGroupIds($user)),
            $projGroup,
        );
    }

    /**
     * The caller's own tier for a project ('admin'|'chair'|'active'|'observer'),
     * from one getUserGroupIds call.
     */
    public function tierFor(string $uid, ?string $projGroup): string {
        $user = $this->users->get($uid);
        if ($user === null) {
            return WorkingGroupRolePolicy::TIER_OBSERVER;
        }
        $ids = array_values($this->groups->getUserGroupIds($user));
        return WorkingGroupRolePolicy::tierFor(in_array('admin', $ids, true), $ids, $projGroup);
    }

    /**
     * The global admins (enabled members of org-admins / legacy-superadmin), sorted by name.
     * They count as active members of every project (owner, 2026-12-08), so every "active" list
     * folds them in. They are never used to decide whether a project HAS active members.
     *
     * @return list<array{uid:string, displayName:string}>
     */
    public static function globalAdminRows(IGroupManager $groups): array {
        $out = [];
        foreach (GlobalAdmins::groups() as $gid) {
            try {
                foreach ($groups->get($gid)?->getUsers() ?? [] as $user) {
                    if ($user instanceof IUser && $user->isEnabled()) {
                        $out[$user->getUID()] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
                    }
                }
            } catch (\Throwable) {
                // A missing or unreadable admin group must not break member lists.
            }
        }
        $rows = array_values($out);
        usort($rows, static fn (array $a, array $b): int => strcasecmp($a['displayName'], $b['displayName']));
        return $rows;
    }

    /** Pure: the one proj-* group a project's members are managed through, or null (see GlobalAdmins). */
    public static function pickGroup(array $groupIds): ?string {
        return GlobalAdmins::pickProjectGroup($groupIds);
    }

    /**
     * Group lists for many collectives in one query (see ResourceResolver::groupsForMany); feed each
     * to pickGroup().
     *
     * @param list<int> $collectiveIds
     * @return array<int, list<string>>
     */
    public function groupsForMany(array $collectiveIds): array {
        return $this->resolver->groupsForMany($collectiveIds);
    }

    public function groupFor(int $collectiveId): ?string {
        return self::pickGroup($this->resolver->groupsFor($collectiveId));
    }

    /**
     * Working group chairs: members of the project's chair-<slug> group who are also in the
     * project group itself. Empty while no chair group exists (nothing is provisioned yet).
     *
     * @return list<array{uid:string, displayName:string}>
     */
    public function chairsFor(?string $projGroup): array {
        $chairGroup = WorkingGroupRolePolicy::chairGroup($projGroup);
        if ($chairGroup === null) {
            return [];
        }
        try {
            $cg = $this->groups->get($chairGroup);
            $pg = $this->groups->get((string)$projGroup);
            if ($cg === null || $pg === null) {
                return [];
            }
            $out = [];
            foreach ($cg->getUsers() as $user) {
                if (!$user instanceof IUser || !$user->isEnabled() || !$pg->inGroup($user)) {
                    continue;
                }
                $out[] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
            }
            usort($out, static fn (array $a, array $b): int => strcasecmp($a['displayName'], $b['displayName']));
            return array_slice($out, 0, self::MAX_CHAIRS);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: chair lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }
    }

    /**
     * The group page's member rows below the chairs: active members (tier-active-<slug>) and,
     * only when $withObservers (admins and chairs), observers (everyone else in the project
     * group). Chairs are left out of both. Each list is capped at MAX_ROW with the true total.
     *
     * @return array{active:array{members:list<array{uid:string, displayName:string}>, total:int}, observers:?array{members:list<array{uid:string, displayName:string}>, total:int}}
     */
    public function tierRoster(?string $projGroup, bool $withObservers): array {
        $empty = ['members' => [], 'total' => 0];
        $out = ['active' => $empty, 'observers' => $withObservers ? $empty : null];
        $activeGroup = WorkingGroupRolePolicy::activeGroup($projGroup);
        if ($activeGroup === null) {
            return $out;
        }
        try {
            $pg = $this->groups->get((string)$projGroup);
            if ($pg === null) {
                return $out;
            }
            $chairUids = array_column($this->chairsFor($projGroup), 'uid');
            $activeUids = [];
            foreach ($this->groups->get($activeGroup)?->getUsers() ?? [] as $u) {
                if ($u instanceof IUser) {
                    $activeUids[$u->getUID()] = true;
                }
            }
            // Global admins are active everywhere (they reach the project through org-admins, not its group).
            foreach (self::globalAdminRows($this->groups) as $row) {
                $activeUids[$row['uid']] = true;
            }
            $active = [];
            $observers = [];
            $seen = [];
            foreach (self::globalAdminRows($this->groups) as $row) {
                if (!in_array($row['uid'], $chairUids, true)) {
                    $active[] = $row;
                    $seen[$row['uid']] = true;
                }
            }
            foreach ($pg->getUsers() as $user) {
                if ($user instanceof IUser && isset($seen[$user->getUID()])) {
                    continue;
                }
                if (!$user instanceof IUser || !$user->isEnabled() || in_array($user->getUID(), $chairUids, true)) {
                    continue;
                }
                $row = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
                if (isset($activeUids[$row['uid']])) {
                    $active[] = $row;
                } elseif ($withObservers) {
                    $observers[] = $row;
                }
            }
            $pack = static function (array $rows): array {
                usort($rows, static fn (array $a, array $b): int => strcasecmp($a['displayName'], $b['displayName']));
                return ['members' => array_slice($rows, 0, self::MAX_ROW), 'total' => count($rows)];
            };
            return ['active' => $pack($active), 'observers' => $withObservers ? $pack($observers) : null];
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: tier roster failed: ' . $e->getMessage(), ['exception' => $e]);
            return $out;
        }
    }

    /**
     * The "Add all active members" set for event emails: the project group's chairs and active
     * members (tier-active-<slug>), enabled accounts only, sorted by name, without a row cap.
     *
     * @return list<array{uid:string, displayName:string}>
     */
    public function chairsAndActive(?string $projGroup, bool $withGlobalAdmins = true): array {
        $out = [];
        foreach ($this->chairsFor($projGroup) as $row) {
            $out[$row['uid']] = $row;
        }
        $activeGroup = WorkingGroupRolePolicy::activeGroup($projGroup);
        try {
            $pg = $projGroup === null ? null : $this->groups->get($projGroup);
            if ($activeGroup !== null && $pg !== null) {
                foreach ($this->groups->get($activeGroup)?->getUsers() ?? [] as $user) {
                    if ($user instanceof IUser && $user->isEnabled() && $pg->inGroup($user)) {
                        $out[$user->getUID()] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
                    }
                }
            }
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: active member lookup failed: ' . $e->getMessage(), ['exception' => $e]);
        }
        if ($withGlobalAdmins && $activeGroup !== null) {
            foreach (self::globalAdminRows($this->groups) as $row) {
                $out[$row['uid']] ??= $row;
            }
        }
        $rows = array_values($out);
        usort($rows, static fn (array $a, array $b): int => strcasecmp($a['displayName'], $b['displayName']));
        return $rows;
    }

    /**
     * Any enabled account, by name (2+ characters, matched on display name or user id) or by a
     * complete email address. Never matches part of an address and never returns one: member
     * addresses are private, so a partial match would let someone guess them letter by letter.
     * Accounts without an email address are skipped (they could not be emailed anyway; this also
     * leaves out service accounts).
     *
     * @return list<array{uid:string, displayName:string}>
     */
    public function searchPeople(string $q, int $limit = self::MAX_RESULTS): array {
        $q = trim($q);
        if (mb_strlen($q) < 2) {
            return [];
        }
        $out = [];
        $take = function (IUser $user) use (&$out, $limit): void {
            if (count($out) >= $limit || !$user->isEnabled() || (string)$user->getEMailAddress() === '') {
                return;
            }
            $out[$user->getUID()] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
        };
        if (filter_var($q, FILTER_VALIDATE_EMAIL) !== false) {
            foreach ($this->users->getByEmail($q) as $user) {
                $take($user);
            }
            return array_values($out);
        }
        // The exact user id first (e.g. "admin2"): a backend's search may not match on it.
        $exact = $this->users->get($q) ?? $this->users->get(mb_strtolower($q));
        if ($exact instanceof IUser && strcasecmp($exact->getUID(), $q) === 0) {
            $take($exact);
        }
        foreach ($this->users->search($q, $limit * 3) as $user) {
            if ($user instanceof IUser) {
                $take($user);
            }
        }
        // 1.42.1: any part of the display name (a surname, "inn") or of the email address. The
        // directory search above only matches the start of a name or id. Brute-forcing addresses
        // is not a concern here (decided 2026-12-09). The rows carry no address; callers add one where needed.
        foreach ($this->accountsMatching($q, $limit * 3) as $matchUid) {
            $user = $this->users->get($matchUid);
            if ($user instanceof IUser) {
                $take($user);
            }
        }
        return array_values($out);
    }

    /**
     * Uids whose display name or email contains $q (case-insensitive), from Nextcloud's account data.
     *
     * @return list<string>
     */
    private function accountsMatching(string $q, int $limit): array {
        try {
            $db = Server::get(\OCP\IDBConnection::class);
            $qb = $db->getQueryBuilder();
            $like = '%' . $db->escapeLikeParameter(mb_strtolower($q)) . '%';
            $qb->selectDistinct('uid')
                ->from('accounts_data')
                ->where($qb->expr()->in('name', $qb->createNamedParameter(['displayname', 'email'], \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_STR_ARRAY)))
                ->andWhere($qb->expr()->iLike('value', $qb->createNamedParameter($like)))
                ->setMaxResults($limit);
            $res = $qb->executeQuery();
            $uids = [];
            while (($row = $res->fetch()) !== false) {
                $uids[] = (string)$row['uid'];
            }
            $res->closeCursor();
            return $uids;
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: account search failed', ['exception' => $e]);
            return [];
        }
    }

    /** @return list<array{uid:string, displayName:string}> */
    public function candidates(string $group, string $q): array {
        $q = trim($q);
        if (mb_strlen($q) < 2) {
            return [];
        }
        $g = $this->groups->get($group);
        $out = [];
        foreach ($this->users->search($q, self::MAX_RESULTS * 2) as $user) {
            if (!$user instanceof IUser || !$user->isEnabled()) {
                continue;
            }
            if ($g !== null && $g->inGroup($user)) {
                continue;
            }
            $out[] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
            if (count($out) >= self::MAX_RESULTS) {
                break;
            }
        }
        return $out;
    }

    /**
     * @param list<string> $uids
     * @return list<array{uid:string, ok:bool, added?:bool, error?:string}>
     * @throws MembersException
     */
    public function add(string $actor, string $group, array $uids, string $actorRole = 'admin'): array {
        $uids = array_values(array_unique(array_filter($uids, 'is_string')));
        if ($uids === [] || count($uids) > self::MAX_ADD) {
            throw new MembersException('Choose between 1 and ' . self::MAX_ADD . ' users.', 400);
        }
        $known = [];
        $results = [];
        foreach ($uids as $uid) {
            if ($this->users->get($uid) === null) {
                $results[$uid] = ['uid' => $uid, 'ok' => false, 'error' => 'unknown user'];
            } else {
                $known[] = $uid;
            }
        }
        if ($known !== []) {
            foreach ($this->callPortal($actor, $group, $known, 'POST', $actorRole) as $r) {
                if (isset($r['uid']) && is_string($r['uid'])) {
                    $results[$r['uid']] = $r;
                }
            }
        }
        return array_values($results);
    }

    /**
     * Current members of the project group (the lldap-mirrored Nextcloud group), for the
     * Manage members dialog. Unlike the header avatars this is not capped to a handful.
     *
     * @return list<array{uid:string, displayName:string}>
     */
    public function groupMembers(string $group): array {
        $g = $this->groups->get($group);
        if ($g === null) {
            return [];
        }
        $out = [];
        foreach ($g->getUsers() as $user) {
            if ($user instanceof IUser) {
                $out[] = ['uid' => $user->getUID(), 'displayName' => $user->getDisplayName()];
            }
        }
        usort($out, static fn ($a, $b) => strcasecmp($a['displayName'], $b['displayName']));
        return $out;
    }

    /**
     * Pure: split requested uids into those that may be removed and per-uid refusals.
     * The acting admin can never remove themselves, and the group may not end up empty.
     *
     * @param list<string> $current uids currently in the group
     * @param list<string> $requested
     * @return array{allowed:list<string>, refused:list<array{uid:string, ok:bool, error:string}>, emptiesGroup:bool}
     */
    public static function planRemoval(string $actor, array $current, array $requested): array {
        $allowed = [];
        $refused = [];
        foreach ($requested as $uid) {
            if (strcasecmp($uid, $actor) === 0) {
                $refused[] = ['uid' => $uid, 'ok' => false, 'error' => 'you cannot remove yourself'];
            } else {
                $allowed[] = $uid;
            }
        }
        $remaining = array_filter(
            $current,
            static fn ($u) => !in_array(strtolower($u), array_map('strtolower', $allowed), true),
        );
        return [
            'allowed' => $allowed,
            'refused' => $refused,
            'emptiesGroup' => $allowed !== [] && count($remaining) === 0,
        ];
    }

    /**
     * @param list<string> $uids
     * @return list<array{uid:string, ok:bool, removed?:bool, error?:string}>
     * @throws MembersException
     */
    public function remove(string $actor, string $group, array $uids): array {
        $uids = array_values(array_unique(array_filter($uids, 'is_string')));
        if ($uids === [] || count($uids) > self::MAX_ADD) {
            throw new MembersException('Choose between 1 and ' . self::MAX_ADD . ' users.', 400);
        }
        $current = array_column($this->groupMembers($group), 'uid');
        $plan = self::planRemoval($actor, $current, $uids);
        if ($plan['emptiesGroup']) {
            throw new MembersException('A project must keep at least one member.', 409);
        }
        $results = [];
        foreach ($plan['refused'] as $r) {
            $results[$r['uid']] = $r;
        }
        if ($plan['allowed'] !== []) {
            foreach ($this->callPortal($actor, $group, $plan['allowed'], 'DELETE') as $r) {
                if (isset($r['uid']) && is_string($r['uid'])) {
                    $results[$r['uid']] = $r;
                }
            }
        }
        return array_values($results);
    }

    /** @return list<array<string,mixed>> */
    private function callPortal(string $actor, string $group, array $uids, string $method = 'POST', string $actorRole = 'admin'): array {
        $secret = $this->appConfig->getValueString('projecthub', 'portal_members_secret', '');
        if ($secret === '') {
            throw new MembersException('Managing members is not configured on this server.', 503);
        }
        $base = rtrim($this->appConfig->getValueString('projecthub', 'portal_url', self::DEFAULT_PORTAL_URL), '/');
        try {
            $client = $this->http->newClient();
            $options = [
                'headers' => ['X-ProjectHub-Secret' => $secret, 'Content-Type' => 'application/json'],
                'body' => json_encode(['group' => $group, 'uids' => $uids, 'actor' => $actor, 'actorRole' => $actorRole], JSON_THROW_ON_ERROR),
                'timeout' => 20,
                'nextcloud' => ['allow_local_address' => true],
            ];
            $url = $base . '/api/internal/projecthub/members';
            $resp = $method === 'DELETE' ? $client->delete($url, $options) : $client->post($url, $options);
            $data = json_decode((string)$resp->getBody(), true);
        } catch (\Throwable $e) {
            // Never include request options (they hold the secret) in the log line.
            $this->logger->warning('projecthub: portal members call failed: ' . get_class($e) . ' ' . $e->getMessage());
            throw new MembersException('The portal could not be reached. Try again shortly.', 502);
        }
        if (!is_array($data) || !is_array($data['results'] ?? null)) {
            throw new MembersException('Unexpected portal response.', 502);
        }
        return $data['results'];
    }

    /** Portal actions behind "I'd Like to Participate" (server/services/participation.service.ts). */
    public const PARTICIPATION_ACTIONS = ['status', 'request', 'step-back'];

    /**
     * Ask the portal about, or change, the caller's own participation in a project:
     * 'status' (is a request pending?), 'request' (make the caller active at once and mail admins and chairs an FYI;
     * idempotent) or 'step-back' (active -> observing, FYI mail). The portal
     * re-checks the tier against lldap, so this side's view of the tier is advisory only.
     *
     * @return array<string,mixed> the portal's JSON body
     * @throws MembersException carrying the portal's message and status
     */
    public function participation(string $action, string $uid, string $group, string $displayName, string $groupName): array {
        if (!in_array($action, self::PARTICIPATION_ACTIONS, true)) {
            throw new MembersException('Unknown action.', 400);
        }
        $secret = $this->appConfig->getValueString('projecthub', 'portal_members_secret', '');
        if ($secret === '') {
            throw new MembersException('Participation requests are not configured on this server.', 503);
        }
        $base = rtrim($this->appConfig->getValueString('projecthub', 'portal_url', self::DEFAULT_PORTAL_URL), '/');
        try {
            $resp = $this->http->newClient()->post($base . '/api/internal/projecthub/participation/' . $action, [
                'headers' => ['X-ProjectHub-Secret' => $secret, 'Content-Type' => 'application/json'],
                'body' => json_encode(
                    ['uid' => $uid, 'group' => $group, 'displayName' => $displayName, 'groupName' => $groupName],
                    JSON_THROW_ON_ERROR,
                ),
                'timeout' => 30,
                // Read the portal's 4xx message (e.g. "Chairs can't step back...") instead of throwing.
                'http_errors' => false,
                'nextcloud' => ['allow_local_address' => true],
            ]);
            $status = $resp->getStatusCode();
            $data = json_decode((string)$resp->getBody(), true);
        } catch (\Throwable $e) {
            // Never include request options (they hold the secret) in the log line.
            $this->logger->warning('projecthub: portal participation call failed: ' . get_class($e) . ' ' . $e->getMessage());
            throw new MembersException('The portal could not be reached. Try again shortly.', 502);
        }
        return self::participationResult(is_int($status) ? $status : 0, $data);
    }

    /**
     * Pure: map the portal's reply to a result or a MembersException. Portal 4xx messages are
     * written for members and passed through; anything else becomes a generic 502.
     *
     * @return array<string,mixed>
     * @throws MembersException
     */
    public static function participationResult(int $status, mixed $data): array {
        if ($status >= 200 && $status < 300 && is_array($data) && ($data['success'] ?? false) === true) {
            unset($data['success']);
            return $data;
        }
        // 401 means our shared secret was refused: a server misconfiguration, not the member's
        // problem (and a 401 would make the Nextcloud client think its own session ended).
        if ($status >= 400 && $status < 500 && $status !== 401 && is_array($data) && is_string($data['message'] ?? null) && $data['message'] !== '') {
            throw new MembersException($data['message'], $status);
        }
        throw new MembersException('Unexpected portal response.', 502);
    }

    /**
     * Make a portal-side lldap change visible in Nextcloud now instead of at user_ldap's next
     * hourly UpdateGroups run (which is what updates the group-mirror circle). Best effort.
     */
    /**
     * Mirror an lldap membership change into Nextcloud now instead of at the next background sync.
     * With a group, only that group is refreshed. The full sync walks every LDAP group and took
     * 8-22 s inside the member dialog's request (2026-11-30), which read as the dialog freezing.
     */
    public function syncNow(?string $group = null): bool {
        if ($group !== null && $group !== '') {
            try {
                $svc = '\\OCA\\User_LDAP\\Service\\UpdateGroupsService';
                if (class_exists($svc)) {
                    $service = Server::get($svc);
                    if (method_exists($service, 'handleKnownGroups')) {
                        $service->handleKnownGroups([$group]);
                        return true;
                    }
                }
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: single-group LDAP sync failed, falling back to a full sync: ' . $e->getMessage());
            }
        }
        try {
            $class = '\\OCA\\User_LDAP\\Jobs\\UpdateGroups';
            if (!class_exists($class)) {
                return false;
            }
            $job = Server::get($class);
            if (method_exists($job, 'updateGroups')) {
                $job->updateGroups();
                return true;
            }
            if (method_exists($job, 'run')) {
                $job->run(null);
                return true;
            }
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: user_ldap group sync failed: ' . $e->getMessage());
        }
        return false;
    }
}

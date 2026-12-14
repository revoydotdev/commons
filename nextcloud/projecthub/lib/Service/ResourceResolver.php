<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;

/**
 * Finds the Deck board, Talk room and shared calendar that belong to a
 * collective. One implementation, used by HomeController::links() and
 * ProjectDataService, so the two can never disagree.
 *
 * Precedence, per resource:
 *   1. explicit override: app config `projecthub` key `resources.<collectiveId>`
 *      holding JSON {"deckBoardId":int,"talkToken":string,"calendarUri":string,
 *      "groupFolderId":int}. GroupAdminService pins all four before a rename.
 *   2. ACL: resources granted to a group attached to the collective's circle
 *      (Deck board ACL participant, Talk "groups" attendee, calendar share to
 *      principals/groups/<gid>). Several candidates are ranked by exact title,
 *      then normalized title, then lowest id.
 *   3. exact title, then normalized title (the old behaviour)
 *
 * Names alone are ambiguous ("US-South Hub" and "US - South Hub" normalize to
 * the same string); the ACL step plus exact-title ranking keeps them apart.
 */
class ResourceResolver {

    /** Groups attached to (nearly) every circle; never evidence of ownership. org-admins is handled by
     *  GlobalAdmins::projectScope (it is also the Admin project's own group). */
    public const IGNORED_GROUPS = ['legacy-superadmin', 'site-admins', 'site-admins2', 'site-members', 'lldap_admin'];

    /** Circles member types that carry a group id (2 = group, 16 = group-backed circle). */
    public const GROUP_MEMBER_TYPES = [2, 16];

    /** Deck ACL participant type for a group. */
    private const DECK_ACL_GROUP = 1;

    /** @var array<int, list<string>> */
    private array $groupCache = [];

    public function __construct(
        private IDBConnection $db,
        private IConfig $config,
    ) {
    }

    /**
     * @param array{id:int, name:string} $c
     * @return array{deckBoardId:?int, talkToken:?string, calendarUri:?string}
     */
    public function resolve(array $c): array {
        $room = $this->talkRoom($c);
        return [
            'deckBoardId' => $this->deckBoardId($c),
            'talkToken' => $room['token'] ?? null,
            'calendarUri' => $this->calendarUri($c),
        ];
    }

    /** @return array{deckBoardId?:int, talkToken?:string, calendarUri?:string, groupFolderId?:int} */
    public function override(int $collectiveId): array {
        $raw = $this->config->getAppValue('projecthub', 'resources.' . $collectiveId, '');
        if ($raw === '') {
            return [];
        }
        $data = json_decode($raw, true);
        if (!is_array($data)) {
            return [];
        }
        $out = [];
        if (isset($data['deckBoardId']) && is_numeric($data['deckBoardId'])) {
            $out['deckBoardId'] = (int)$data['deckBoardId'];
        }
        if (isset($data['groupFolderId']) && is_numeric($data['groupFolderId'])) {
            $out['groupFolderId'] = (int)$data['groupFolderId'];
        }
        if (isset($data['talkToken']) && is_string($data['talkToken']) && $data['talkToken'] !== '') {
            $out['talkToken'] = $data['talkToken'];
        }
        if (isset($data['calendarUri']) && is_string($data['calendarUri']) && $data['calendarUri'] !== '') {
            $out['calendarUri'] = $data['calendarUri'];
        }
        return $out;
    }

    /** override() for many collectives from one key listing; ids with no override are absent. @param list<int> $collectiveIds */
    public function overridesFor(array $collectiveIds): array {
        $wanted = [];
        foreach (array_unique(array_map('intval', $collectiveIds)) as $id) {
            $wanted['resources.' . $id] = $id;
        }
        $out = [];
        foreach ($this->config->getAppKeys('projecthub') as $key) {
            if (isset($wanted[$key])) {
                $out[$wanted[$key]] = $this->override($wanted[$key]);
            }
        }
        return $out;
    }

    /**
     * Store the override for a collective (replaces the whole value).
     *
     * @param array{deckBoardId?:int, talkToken?:string, calendarUri?:string, groupFolderId?:int} $pins
     */
    public function saveOverride(int $collectiveId, array $pins): void {
        $this->config->setAppValue('projecthub', 'resources.' . $collectiveId, json_encode($pins, JSON_UNESCAPED_SLASHES));
    }

    /** @return list<string> group ids attached to the collective's circle */
    public function groupsFor(int $collectiveId): array {
        if (isset($this->groupCache[$collectiveId])) {
            return $this->groupCache[$collectiveId];
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('m.user_id')
            ->from('collectives', 'c')
            ->innerJoin('c', 'circles_member', 'm', $qb->expr()->eq('m.circle_id', 'c.circle_unique_id'))
            ->where($qb->expr()->eq('c.id', $qb->createNamedParameter($collectiveId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->in('m.user_type', $qb->createNamedParameter(self::GROUP_MEMBER_TYPES, IQueryBuilder::PARAM_INT_ARRAY)));
        $r = $qb->executeQuery();
        $groups = [];
        while ($row = $r->fetch()) {
            $gid = (string)$row['user_id'];
            if ($gid !== '' && !in_array($gid, self::IGNORED_GROUPS, true)) {
                $groups[] = $gid;
            }
        }
        $r->closeCursor();
        return $this->groupCache[$collectiveId] = GlobalAdmins::projectScope($groups);
    }

    /**
     * groupsFor() for many collectives with one chunked query. Every requested id is in the result
     * (empty list when it has no groups); ids already cached are not queried again, and every id
     * seeds $groupCache so later groupsFor() calls are free.
     *
     * @param list<int> $collectiveIds
     * @return array<int, list<string>>
     */
    public function groupsForMany(array $collectiveIds): array {
        $ids = array_values(array_unique(array_map('intval', $collectiveIds)));
        $missing = array_values(array_filter($ids, fn(int $id): bool => !isset($this->groupCache[$id])));
        foreach (array_chunk($missing, 1000) as $chunk) {
            $qb = $this->db->getQueryBuilder();
            $qb->selectDistinct(['c.id', 'm.user_id'])
                ->from('collectives', 'c')
                ->innerJoin('c', 'circles_member', 'm', $qb->expr()->eq('m.circle_id', 'c.circle_unique_id'))
                ->where($qb->expr()->in('c.id', $qb->createNamedParameter($chunk, IQueryBuilder::PARAM_INT_ARRAY)))
                ->andWhere($qb->expr()->in('m.user_type', $qb->createNamedParameter(self::GROUP_MEMBER_TYPES, IQueryBuilder::PARAM_INT_ARRAY)));
            foreach (self::bucketGroupRows($this->fetchAll($qb), $chunk) as $id => $groups) {
                $this->groupCache[$id] = $groups;
            }
        }
        $out = [];
        foreach ($ids as $id) {
            $out[$id] = $this->groupCache[$id];
        }
        return $out;
    }

    /**
     * Pure: rows of (id, user_id) into the per-collective list groupsFor() would build: '' and
     * IGNORED_GROUPS dropped, then GlobalAdmins::projectScope. Every id in $ids is present.
     * GlobalAdmins::pickProjectGroup sorts its candidates and projectScope only filters, so no
     * consumer depends on the order rows arrive in.
     *
     * @param list<array<string, mixed>> $rows
     * @param list<int> $ids
     * @return array<int, list<string>>
     */
    public static function bucketGroupRows(array $rows, array $ids): array {
        $raw = [];
        foreach ($ids as $id) {
            $raw[(int)$id] = [];
        }
        foreach ($rows as $row) {
            $id = (int)$row['id'];
            $gid = (string)$row['user_id'];
            if (array_key_exists($id, $raw) && $gid !== '' && !in_array($gid, self::IGNORED_GROUPS, true)) {
                $raw[$id][] = $gid;
            }
        }
        $out = [];
        foreach ($raw as $id => $groups) {
            $out[$id] = GlobalAdmins::projectScope($groups);
        }
        return $out;
    }

    /**
     * The Talk room with this token and its group attendees, for ContextService's reverse lookup.
     *
     * @return array{name:string, groups:list<string>}|null null when no such room exists
     */
    public function talkTarget(string $token): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('r.id', 'r.name')->from('talk_rooms', 'r')
            ->where($qb->expr()->eq('r.token', $qb->createNamedParameter($token, IQueryBuilder::PARAM_STR)))
            ->setMaxResults(1);
        $rows = $this->fetchAll($qb);
        if ($rows === []) {
            return null;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('a.actor_id')->from('talk_attendees', 'a')
            ->where($qb->expr()->eq('a.room_id', $qb->createNamedParameter((int)$rows[0]['id'], IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('a.actor_type', $qb->createNamedParameter('groups', IQueryBuilder::PARAM_STR)));
        return [
            'name' => (string)$rows[0]['name'],
            'groups' => array_map(static fn(array $r): string => (string)$r['actor_id'], $this->fetchAll($qb)),
        ];
    }

    /**
     * The active (not archived, not deleted) Deck board and its group ACL participants.
     *
     * @return array{title:string, groups:list<string>}|null null when absent or inactive
     */
    public function deckTarget(int $boardId): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('b.id', 'b.title')->from('deck_boards', 'b')
            ->where($qb->expr()->eq('b.id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('b.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('b.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->setMaxResults(1);
        $rows = $this->fetchAll($qb);
        if ($rows === []) {
            return null;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('a.participant')->from('deck_board_acl', 'a')
            ->where($qb->expr()->eq('a.board_id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('a.type', $qb->createNamedParameter(self::DECK_ACL_GROUP, IQueryBuilder::PARAM_INT)));
        return [
            'title' => (string)$rows[0]['title'],
            'groups' => array_map(static fn(array $r): string => (string)$r['participant'], $this->fetchAll($qb)),
        ];
    }

    /**
     * Group ids that calendars stored under any of $uris are shared to.
     *
     * @param list<string> $uris
     * @return list<string> empty when no such calendar exists or none is shared to a group
     */
    public function calendarShareGroups(array $uris): array {
        if ($uris === []) {
            return [];
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('s.principaluri')
            ->from('dav_shares', 's')
            ->innerJoin('s', 'calendars', 'cal', $qb->expr()->eq('cal.id', 's.resourceid'))
            ->where($qb->expr()->eq('s.type', $qb->createNamedParameter('calendar', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->in('cal.uri', $qb->createNamedParameter(array_slice($uris, 0, 1000), IQueryBuilder::PARAM_STR_ARRAY)));
        $prefix = 'principals/groups/';
        $out = [];
        foreach ($this->fetchAll($qb) as $r) {
            $p = (string)$r['principaluri'];
            if (str_starts_with($p, $prefix)) {
                $out[] = substr($p, strlen($prefix));
            }
        }
        return $out;
    }

    /** @param array{id:int, name:string} $c */
    public function deckBoardId(array $c): ?int {
        $ov = $this->override((int)$c['id']);
        if (isset($ov['deckBoardId'])) {
            return $ov['deckBoardId'];
        }
        $name = (string)$c['name'];

        $groups = $this->groupsFor((int)$c['id']);
        if ($groups !== []) {
            $qb = $this->db->getQueryBuilder();
            $qb->selectDistinct('b.id')->addSelect('b.title')
                ->from('deck_boards', 'b')
                ->innerJoin('b', 'deck_board_acl', 'a', $qb->expr()->eq('a.board_id', 'b.id'))
                ->where($qb->expr()->eq('b.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
                ->andWhere($qb->expr()->eq('b.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->eq('a.type', $qb->createNamedParameter(self::DECK_ACL_GROUP, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->in('a.participant', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)));
            $picked = self::pick($this->fetchAll($qb), 'title', [$name], [$name], 'id', self::adminGroupsOnly($groups));
            if ($picked !== null) {
                return (int)$picked['id'];
            }
        }

        $qb = $this->db->getQueryBuilder();
        $qb->select('b.id', 'b.title')
            ->from('deck_boards', 'b')
            ->where($qb->expr()->eq('b.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('b.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
        $picked = self::pick($this->fetchAll($qb), 'title', [$name], [$name], 'id', true);
        return $picked !== null ? (int)$picked['id'] : null;
    }

    /**
     * @param array{id:int, name:string} $c
     * @return array{id:int, token:string, name:string, last_message:mixed, last_activity:mixed}|null
     */
    public function talkRoom(array $c): ?array {
        $name = (string)$c['name'];
        $ov = $this->override((int)$c['id']);
        $chat = [$name . ' – Chat'];
        $select = ['r.id', 'r.token', 'r.name', 'r.last_message', 'r.last_activity'];

        if (isset($ov['talkToken'])) {
            $qb = $this->db->getQueryBuilder();
            $qb->select(...$select)->from('talk_rooms', 'r')
                ->where($qb->expr()->eq('r.token', $qb->createNamedParameter($ov['talkToken'], IQueryBuilder::PARAM_STR)))
                ->setMaxResults(1);
            $rows = $this->fetchAll($qb);
            if ($rows !== []) {
                return self::roomRow($rows[0]);
            }
        }

        $groups = $this->groupsFor((int)$c['id']);
        if ($groups !== []) {
            $qb = $this->db->getQueryBuilder();
            $qb->selectDistinct($select)
                ->from('talk_rooms', 'r')
                ->innerJoin('r', 'talk_attendees', 'a', $qb->expr()->eq('a.room_id', 'r.id'))
                ->where($qb->expr()->eq('a.actor_type', $qb->createNamedParameter('groups', IQueryBuilder::PARAM_STR)))
                ->andWhere($qb->expr()->in('a.actor_id', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)));
            // A group's public room ("<name> – Public", PublicRoomService) has the same groups; never pick it.
            $public = $this->publicRoomTokens();
            $rows = array_values(array_filter($this->fetchAll($qb), static fn(array $r): bool => !in_array((string)$r['token'], $public, true)));
            $picked = self::pick($rows, 'name', $chat, [$name . ' Chat'], 'id', self::adminGroupsOnly($groups));
            if ($picked !== null) {
                return self::roomRow($picked);
            }
        }

        // Bare "{name}" rooms are legacy owner-only rooms and are never matched.
        $qb = $this->db->getQueryBuilder();
        $qb->select(...$select)->from('talk_rooms', 'r');
        $picked = self::pick($this->fetchAll($qb), 'name', $chat, [$name . ' Chat'], 'id', true);
        return $picked !== null ? self::roomRow($picked) : null;
    }

    /**
     * URI of the calendar as stored for its owner. A user it is shared to sees
     * it as "<uri>_shared_by_<owner>" (see matchesCalendarUri()).
     *
     * @param array{id:int, name:string} $c
     */
    public function calendarUri(array $c): ?string {
        $ov = $this->override((int)$c['id']);
        if (isset($ov['calendarUri'])) {
            return $ov['calendarUri'];
        }
        $groups = $this->groupsFor((int)$c['id']);
        if ($groups === []) {
            return null;
        }
        $name = (string)$c['name'];
        $principals = array_map(static fn(string $g): string => 'principals/groups/' . $g, $groups);

        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['cal.id', 'cal.uri', 'cal.displayname'])
            ->from('dav_shares', 's')
            ->innerJoin('s', 'calendars', 'cal', $qb->expr()->eq('cal.id', 's.resourceid'))
            ->where($qb->expr()->eq('s.type', $qb->createNamedParameter('calendar', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->in('s.principaluri', $qb->createNamedParameter($principals, IQueryBuilder::PARAM_STR_ARRAY)));
        $picked = self::pick($this->fetchAll($qb), 'displayname', [$name . ' Schedule', $name], [$name . ' Schedule', $name], 'id', self::adminGroupsOnly($groups));
        return $picked !== null ? (string)$picked['uri'] : null;
    }

    /**
     * Numeric id of the calendar stored under $uri. Several owners can use the
     * same uri, so a clash is settled by the share to one of the collective's groups.
     */
    public function calendarIdForUri(string $uri, int $collectiveId): ?int {
        $qb = $this->db->getQueryBuilder();
        $qb->select('cal.id')->from('calendars', 'cal')
            ->where($qb->expr()->eq('cal.uri', $qb->createNamedParameter($uri, IQueryBuilder::PARAM_STR)));
        $ids = array_map(static fn(array $r): int => (int)$r['id'], $this->fetchAll($qb));
        if (count($ids) <= 1) {
            return $ids[0] ?? null;
        }
        $groups = $this->groupsFor($collectiveId);
        if ($groups === []) {
            return null;
        }
        $principals = array_map(static fn(string $g): string => 'principals/groups/' . $g, $groups);
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('s.resourceid')->from('dav_shares', 's')
            ->where($qb->expr()->eq('s.type', $qb->createNamedParameter('calendar', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->in('s.resourceid', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->in('s.principaluri', $qb->createNamedParameter($principals, IQueryBuilder::PARAM_STR_ARRAY)));
        $shared = array_map(static fn(array $r): int => (int)$r['resourceid'], $this->fetchAll($qb));
        return count($shared) === 1 ? $shared[0] : null;
    }

    /**
     * Group folder mounted under the collective's name (its "Files" area), or null.
     * With $collectiveId an explicit pin wins over the mount-point lookup.
     */
    public function groupFolderId(string $name, ?int $collectiveId = null): ?int {
        if ($collectiveId !== null) {
            $ov = $this->override($collectiveId);
            if (isset($ov['groupFolderId'])) {
                return $ov['groupFolderId'];
            }
        }
        $qb = $this->db->getQueryBuilder();
        $qb->select('folder_id')
            ->from('group_folders')
            ->where($qb->expr()->eq('mount_point', $qb->createNamedParameter($name, IQueryBuilder::PARAM_STR)))
            ->setMaxResults(1);
        $r = $qb->executeQuery();
        $row = $r->fetch();
        $r->closeCursor();
        return $row !== false ? (int)$row['folder_id'] : null;
    }

    /** True when a calendar URI seen by a user is the (possibly shared-copy of) $uri. */
    public static function matchesCalendarUri(string $seen, string $uri): bool {
        return $seen === $uri || str_starts_with($seen, $uri . '_shared_by_');
    }

    /**
     * Rank candidates: exact title match beats normalized match beats the rest
     * (the rest only when $allowUnranked is false, i.e. the candidates already
     * passed an ACL filter); ties go to the lowest id.
     *
     * @param list<array<string, mixed>> $rows
     * @param list<string> $exact       titles that count as exact
     * @param list<string>|null $fuzzy  titles whose normalized form counts as a match
     * @param bool $requireMatch        drop rows that match neither exact nor fuzzy
     * @return array<string, mixed>|null
     */
    public static function pick(array $rows, string $titleKey, array $exact, ?array $fuzzy, string $idKey, bool $requireMatch = false): ?array {
        $fuzzy ??= [];
        $wanted = array_map([self::class, 'normName'], $fuzzy);
        $best = null;
        $bestScore = -1;
        foreach ($rows as $row) {
            $title = (string)($row[$titleKey] ?? '');
            if (in_array($title, $exact, true)) {
                $score = 2;
            } elseif ($wanted !== [] && self::normName($title) !== '' && in_array(self::normName($title), $wanted, true)) {
                $score = 1;
            } else {
                $score = 0;
            }
            if ($requireMatch && $score === 0) {
                continue;
            }
            if ($score > $bestScore || ($score === $bestScore && $best !== null && (int)$row[$idKey] < (int)$best[$idKey])) {
                $best = $row;
                $bestScore = $score;
            }
        }
        return $best;
    }

    /**
     * True when a project's only groups are global-admin groups (org-admins, e.g. Basecamp Backup).
     * org-admins is attached to every project's room, board and calendar, so for such a project a
     * group match proves nothing: only a name match may pick a resource. Without this, Basecamp
     * Backup claimed the Admin chat, the Podcast board and the Admin calendar in the project bar.
     *
     * @param list<string> $groups
     */
    public static function adminGroupsOnly(array $groups): bool {
        return $groups !== [] && array_diff($groups, GlobalAdmins::groups()) === [];
    }

    /** @return list<string> Talk tokens stored under app config `public_room.<id>` */
    private function publicRoomTokens(): array {
        $out = [];
        foreach ($this->config->getAppKeys('projecthub') as $key) {
            if (str_starts_with($key, 'public_room.')) {
                $t = $this->config->getAppValue('projecthub', $key, '');
                if ($t !== '') {
                    $out[] = $t;
                }
            }
        }
        return $out;
    }

    public static function normName(string $s): string {
        return preg_replace('/[^a-z0-9]/', '', strtolower($s)) ?? '';
    }

    /** @return list<array<string, mixed>> */
    private function fetchAll(IQueryBuilder $qb): array {
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();
        return $rows;
    }

    /** @param array<string, mixed> $row */
    private static function roomRow(array $row): array {
        return [
            'id' => (int)$row['id'],
            'token' => (string)$row['token'],
            'name' => (string)$row['name'],
            'last_message' => $row['last_message'] ?? null,
            'last_activity' => $row['last_activity'] ?? null,
        ];
    }
}

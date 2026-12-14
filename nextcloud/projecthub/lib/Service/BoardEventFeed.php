<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCA\ProjectHub\Controller\HomeController;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IGroupManager;
use OCP\IUser;
use OCP\IUserManager;

/**
 * Message Board events for the portal's immediate email (spec
 * project-notifications §5.2; WP 2-A). The source tables are the outbox:
 * events() pages through oc_announcements and announcement comments by id,
 * and collect() works out, for one event, who is emailed now.
 *
 * Security model: the same as DigestCollector (risk R3). Nothing here adopts
 * a user's session or calls another app's view code. Each candidate is
 * re-checked now: enabled, in the collective's circle (their own Collectives
 * list), reading the post through one of its project groups (or a global
 * admin, except in private projects), and their effective email level from
 * EmailLevelProvider. The decision itself is BoardRecipientPolicy::decide().
 * The portal cannot add recipients: it only names an event key.
 */
class BoardEventFeed {

    public const APP = 'projecthub';

    /** @var array<int, array{id:int, name:string, slug:string}> */
    private array $projectInfo = [];

    public function __construct(
        private IDBConnection $db,
        private IConfig $config,
        private IUserManager $users,
        private IGroupManager $groups,
        private PublicLinks $links,
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private EmailLevelProvider $levels,
        private ReplyTokenService $tokens,
    ) {
    }

    /**
     * New posts and user comments after the two cursors, oldest first. A null
     * cursor means "start from now": no events, and the cursor is the current
     * maximum. Cursors advance over rows that are not events (system
     * comments), so the caller never sees them again.
     *
     * @return array{events:list<array<string, mixed>>, postCursor:int, commentCursor:int, more:bool}
     */
    public function events(?int $postAfter, ?int $commentAfter, int $limit): array {
        $events = [];
        $more = false;

        if ($postAfter === null) {
            $postCursor = $this->maxId('announcements', 'announcement_id', null);
            $posts = [];
        } else {
            $qb = $this->db->getQueryBuilder();
            $qb->select('announcement_id', 'announcement_user', 'announcement_time')
                ->from('announcements')
                ->where($qb->expr()->gt('announcement_id', $qb->createNamedParameter($postAfter, IQueryBuilder::PARAM_INT)))
                ->orderBy('announcement_id', 'ASC')
                ->setMaxResults($limit + 1);
            $posts = $this->rows($qb);
            if (count($posts) > $limit) {
                $more = true;
                $posts = array_slice($posts, 0, $limit);
            }
            $postCursor = $posts === [] ? $postAfter : (int)$posts[count($posts) - 1]['announcement_id'];
        }

        if ($commentAfter === null) {
            $commentCursor = $this->maxId('comments', 'id', 'announcement');
            $comments = [];
        } else {
            $qb = $this->db->getQueryBuilder();
            $qb->select('id', 'object_id', 'actor_type', 'actor_id', 'verb', 'creation_timestamp')
                ->from('comments')
                ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('announcement')))
                ->andWhere($qb->expr()->gt('id', $qb->createNamedParameter($commentAfter, IQueryBuilder::PARAM_INT)))
                ->orderBy('id', 'ASC')
                ->setMaxResults($limit + 1);
            $comments = $this->rows($qb);
            if (count($comments) > $limit) {
                $more = true;
                $comments = array_slice($comments, 0, $limit);
            }
            $commentCursor = $comments === [] ? $commentAfter : (int)$comments[count($comments) - 1]['id'];
        }

        $postIds = array_map(static fn(array $r): int => (int)$r['announcement_id'], $posts);
        foreach ($comments as $c) {
            if (ctype_digit((string)$c['object_id'])) {
                $postIds[] = (int)$c['object_id'];
            }
        }
        $projectsByPost = $this->projectsForPosts(array_values(array_unique($postIds)));

        foreach ($posts as $r) {
            $id = (int)$r['announcement_id'];
            $events[] = [
                'key' => BoardRecipientPolicy::eventKey(BoardRecipientPolicy::KIND_POST, $id),
                'kind' => BoardRecipientPolicy::KIND_POST,
                'id' => $id,
                'postId' => $id,
                'projectIds' => $projectsByPost[$id] ?? [],
                'authorUid' => (string)$r['announcement_user'],
                'ts' => (int)$r['announcement_time'],
            ];
        }
        foreach ($comments as $c) {
            if ((string)$c['actor_type'] !== 'users' || (string)$c['verb'] !== 'comment' || !ctype_digit((string)$c['object_id'])) {
                continue;
            }
            $id = (int)$c['id'];
            $postId = (int)$c['object_id'];
            $events[] = [
                'key' => BoardRecipientPolicy::eventKey(BoardRecipientPolicy::KIND_COMMENT, $id),
                'kind' => BoardRecipientPolicy::KIND_COMMENT,
                'id' => $id,
                'postId' => $postId,
                'projectIds' => $projectsByPost[$postId] ?? [],
                'authorUid' => (string)$c['actor_id'],
                'ts' => $this->ts($c['creation_timestamp']) ?? 0,
            ];
        }

        return ['events' => $events, 'postCursor' => $postCursor, 'commentCursor' => $commentCursor, 'more' => $more];
    }

    /**
     * Recipients and content for one event.
     *
     * @return array<string, mixed>
     * @throws \InvalidArgumentException for a malformed event key
     */
    public function collect(string $eventKey): array {
        $parsed = BoardRecipientPolicy::parseEventKey($eventKey);
        if ($parsed === null) {
            throw new \InvalidArgumentException('bad_event_key');
        }
        [$kind, $id] = $parsed;
        $gone = ['eventKey' => $eventKey, 'kind' => $kind, 'gone' => true, 'recipients' => []];

        $comment = null;
        if ($kind === BoardRecipientPolicy::KIND_COMMENT) {
            $comment = $this->commentRow($id);
            if ($comment === null || !ctype_digit((string)$comment['object_id'])) {
                return $gone;
            }
            $postId = (int)$comment['object_id'];
        } else {
            $postId = $id;
        }
        $post = $this->postRow($postId);
        if ($post === null) {
            return $gone;
        }
        $author = $kind === BoardRecipientPolicy::KIND_POST ? (string)$post['announcement_user'] : (string)$comment['actor_id'];
        $base = [
            'eventKey' => $eventKey,
            'kind' => $kind,
            'gone' => false,
            'author' => ['uid' => $author, 'displayName' => $this->displayName($author)],
        ];

        $postGroups = $this->postGroups($postId);
        ['id' => $projectId, 'reason' => $noProject] = $this->projectForPost($postId);
        if ($projectId === null) {
            return $base + ['skip' => $noProject, 'recipients' => []];
        }
        if (in_array($author, DigestPolicy::ignoreUids($this->config->getAppValue(self::APP, 'notify_ignore_uids', '')), true)) {
            return $base + ['skip' => 'ignored_author', 'recipients' => []];
        }

        $projectGroups = $this->resolver->groupsFor($projectId);
        $scopeGroups = array_values(array_intersect($projectGroups, $postGroups));
        $private = in_array($projectId, HomeController::parseIdList($this->config->getAppValue(self::APP, 'private_projects', '')), true);
        $projGroup = MembersService::pickGroup($projectGroups);
        $picks = $this->picks($postId);
        $prior = $kind === BoardRecipientPolicy::KIND_COMMENT ? $this->priorCommenters($postId, $id) : [];
        $event = [
            'kind' => $kind,
            'author' => $author,
            'archived' => false,
            'everyone' => $picks['everyone'],
            'onlyPicked' => $picks['only'],
        ];

        // Reply by email (WP 3-A): a token for every recipient the reply switch
        // admits, observers included, so their reply gets the friendly refusal
        // and a later promotion makes the same email work. canReply is the
        // write permission now; EmailReplyPoster checks it again on arrival.
        $replyMode = BoardRecipientPolicy::replyMode($this->config->getAppValue(self::APP, 'email_reply_mode', 'off'));
        $pilot = BoardRecipientPolicy::pilotUids($this->config->getAppValue(self::APP, 'email_reply_pilot_uids', '[]'));
        $commentsAllowed = (int)$post['allow_comments'] === 1;
        $parentId = $kind === BoardRecipientPolicy::KIND_COMMENT ? $id : null;
        $now = time();

        $recipients = [];
        $skipped = [];
        foreach ($this->candidateUsers($scopeGroups) as $uid => $user) {
            $callerGroups = array_values($this->groups->getUserGroupIds($user));
            $instanceAdmin = in_array('admin', $callerGroups, true);
            $globalAdmin = $instanceAdmin || GlobalAdmins::isMember($callerGroups);
            $inPostGroup = array_intersect($callerGroups, $scopeGroups) !== [];
            $circle = false;
            if ($uid !== $author && $user->isEnabled() && ($inPostGroup || ($globalAdmin && !$private))) {
                $circle = $this->circleMember($uid, $projectId);
            }
            $member = BoardRecipientPolicy::isMember($inPostGroup, $globalAdmin, $circle, $private);
            $email = (string)($user->getEMailAddress() ?? '');
            $decision = BoardRecipientPolicy::decide([
                'uid' => $uid,
                'enabled' => $user->isEnabled(),
                'email' => $email,
                'member' => $member,
                'level' => $member ? $this->levels->effective($uid, $projectId) : EmailLevelProvider::OFF,
                'globalOff' => $member && $this->levels->globalOff($uid),
                'personalNow' => $this->config->getUserValue($uid, self::APP, 'email.personal_now', '1') !== '0',
                'personal' => BoardRecipientPolicy::personal($uid, (string)$post['announcement_user'], $prior),
                'picked' => in_array($uid, $picks['uids'], true),
            ], $event);
            if (!$decision['send']) {
                $skipped[$decision['reason']] = ($skipped[$decision['reason']] ?? 0) + 1;
                continue;
            }
            $token = null;
            if ($commentsAllowed && BoardRecipientPolicy::replyEnabledFor($replyMode, $pilot, $uid)) {
                $token = $this->tokens->mint($uid, $email, $postId, $parentId, $eventKey, $now);
            }
            $recipients[] = [
                'uid' => $uid,
                'email' => $email,
                'displayName' => $user->getDisplayName(),
                'tier' => WorkingGroupRolePolicy::tierFor($instanceAdmin, $callerGroups, $projGroup),
                'reason' => $decision['reason'],
                'canReply' => $token !== null && BoardRecipientPolicy::mayReply($projectGroups, $callerGroups, $instanceAdmin),
                'token' => $token,
            ];
        }
        usort($recipients, static fn(array $a, array $b): int => strcmp($a['uid'], $b['uid']));
        ksort($skipped);
        if (!isset($this->projectInfo[$projectId]) && $author !== '') {
            $this->circleMember($author, $projectId);
        }

        $info =$this->projectInfo[$projectId] ?? ['id' => $projectId, 'name' => '', 'slug' => ''];
        $postUrl = $this->postUrl($projectId, $postId);
        $markdown = BoardPolicy::clean((string)$post['announcement_plain_message']);
        $out = $base + [
            'project' => $info + ['private' => $private, 'url' => $this->projectUrl($projectId)],
            'post' => [
                'id' => $postId,
                'subject' => (string)$post['announcement_subject'],
                'markdown' => $markdown,
                'text' => BoardPolicy::plainText($markdown),
                'excerpt' => BoardPolicy::excerpt($markdown),
                'url' => $postUrl,
                'ts' => (int)$post['announcement_time'],
                'commentsAllowed' => (int)$post['allow_comments'] === 1,
            ],
            'comment' => null,
            'recipients' => $recipients,
            'skipped' => (object)$skipped,
        ];
        if ($comment !== null) {
            $text = BoardPolicy::clean((string)$comment['message']);
            $out['comment'] = [
                'id' => $id,
                'markdown' => $text,
                'text' => BoardPolicy::plainText($text),
                'url' => $postUrl,
                'ts' => $this->ts($comment['creation_timestamp']) ?? 0,
            ];
        }
        return $out;
    }

    /**
     * The project a post belongs to now: its lowest-id non-archived project.
     *
     * @return array{id:?int, reason:?string} reason 'no_project'|'archived' when id is null
     */
    public function projectForPost(int $postId): array {
        $archivedIds = HomeController::parseIdList($this->config->getAppValue(self::APP, 'archived_projects', ''));
        $candidates = [];
        foreach ($this->projectsForPosts([$postId])[$postId] ?? [] as $pid) {
            $candidates[] = ['id' => $pid, 'archived' => in_array($pid, $archivedIds, true)];
        }
        $id = BoardRecipientPolicy::primaryProject($candidates);
        return ['id' => $id, 'reason' => $id !== null ? null : ($candidates === [] ? 'no_project' : 'archived')];
    }

    /**
     * Author-chosen recipients of one post (WP 2-B, oc_projecthub_post_notify).
     * They are only a reason to email now: membership and level are still checked.
     *
     * @return array{uids:list<string>, everyone:bool, only:bool}
     */
    private function picks(int $postId): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('uid')->from('projecthub_post_notify')
            ->where($qb->expr()->eq('post_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)));
        $uids = array_map(static fn(array $r): string => (string)$r['uid'], $this->rows($qb));
        return [
            'uids' => array_values(array_filter($uids, static fn(string $u): bool => $u !== BoardRecipientPolicy::EVERYONE && $u !== BoardRecipientPolicy::ONLY)),
            'everyone' => in_array(BoardRecipientPolicy::EVERYONE, $uids, true),
            'only' => in_array(BoardRecipientPolicy::ONLY, $uids, true),
        ];
    }

    // ---------------------------------------------------------------- helpers

    /**
     * Enabled or not, everyone who could be a recipient: members of the post's
     * project groups, plus the global admins and instance admins.
     *
     * @param list<string> $scopeGroups
     * @return array<string, IUser>
     */
    private function candidateUsers(array $scopeGroups): array {
        $out = [];
        foreach (array_merge($scopeGroups, GlobalAdmins::groups(), ['admin']) as $gid) {
            foreach ($this->groups->get($gid)?->getUsers() ?? [] as $user) {
                if ($user instanceof IUser) {
                    $out[$user->getUID()] = $user;
                }
            }
        }
        ksort($out, SORT_STRING);
        return $out;
    }

    /** The user's own Collectives list contains the project; remembers its name for the response. */
    private function circleMember(string $uid, int $projectId): bool {
        $c = $this->collectives->findForUser($uid, $projectId);
        if ($c === null) {
            return false;
        }
        $this->projectInfo[$projectId] ??= ['id' => $projectId, 'name' => (string)$c['name'], 'slug' => (string)$c['slug']];
        return true;
    }

    /**
     * Collective ids each post belongs to: collectives whose circle carries
     * one of the post's groups (ResourceResolver::IGNORED_GROUPS excluded).
     *
     * @param list<int> $postIds
     * @return array<int, list<int>>
     */
    private function projectsForPosts(array $postIds): array {
        if ($postIds === []) {
            return [];
        }
        $qb = $this->db->getQueryBuilder();
        $qb->select('announcement_id', 'gid')->from('announcements_map')
            ->where($qb->expr()->in('announcement_id', $qb->createNamedParameter($postIds, IQueryBuilder::PARAM_INT_ARRAY)));
        $gidsByPost = [];
        $allGids = [];
        foreach ($this->rows($qb) as $r) {
            $gid = (string)$r['gid'];
            if ($gid === '' || in_array($gid, ResourceResolver::IGNORED_GROUPS, true)) {
                continue;
            }
            $gidsByPost[(int)$r['announcement_id']][] = $gid;
            $allGids[$gid] = true;
        }
        if ($allGids === []) {
            return [];
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['c.id', 'm.user_id'])
            ->from('collectives', 'c')
            ->innerJoin('c', 'circles_member', 'm', $qb->expr()->eq('m.circle_id', 'c.circle_unique_id'))
            ->where($qb->expr()->in('m.user_type', $qb->createNamedParameter(ResourceResolver::GROUP_MEMBER_TYPES, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->in('m.user_id', $qb->createNamedParameter(array_keys($allGids), IQueryBuilder::PARAM_STR_ARRAY)))
            // A trashed collective keeps its circle and its groups. Without this a post resolved to
            // the trashed twin (lower id) of a live project: no name, no recipients, wrong link.
            ->andWhere($qb->expr()->isNull('c.trash_timestamp'));
        $collectivesByGid = [];
        foreach ($this->rows($qb) as $r) {
            $collectivesByGid[(string)$r['user_id']][] = (int)$r['id'];
        }
        // org-admins is attached to every project for the global admins, but a post to it belongs
        // only to the project whose own group it is (the Admin project).
        if (isset($collectivesByGid[GlobalAdmins::group()])) {
            $collectivesByGid[GlobalAdmins::group()] = array_values(array_filter(
                $collectivesByGid[GlobalAdmins::group()],
                fn (int $id): bool => in_array(GlobalAdmins::group(), $this->resolver->groupsFor($id), true),
            ));
        }
        $out = [];
        foreach ($gidsByPost as $postId => $gids) {
            $ids = [];
            foreach ($gids as $gid) {
                array_push($ids, ...($collectivesByGid[$gid] ?? []));
            }
            $ids = array_values(array_unique($ids));
            sort($ids);
            $out[$postId] = $ids;
        }
        return $out;
    }

    /** @return list<string> */
    private function postGroups(int $postId): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('gid')->from('announcements_map')
            ->where($qb->expr()->eq('announcement_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)));
        return array_map(static fn(array $r): string => (string)$r['gid'], $this->rows($qb));
    }

    /** @return array<string, mixed>|null */
    private function postRow(int $postId): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('announcement_id', 'announcement_time', 'announcement_user', 'announcement_subject', 'announcement_plain_message', 'allow_comments')
            ->from('announcements')
            ->where($qb->expr()->eq('announcement_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)))
            ->setMaxResults(1);
        return $this->rows($qb)[0] ?? null;
    }

    /** A user comment on an announcement, or null. @return array<string, mixed>|null */
    private function commentRow(int $id): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('id', 'object_id', 'actor_id', 'message', 'creation_timestamp')
            ->from('comments')
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('object_type', $qb->createNamedParameter('announcement')))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
            ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment')))
            ->setMaxResults(1);
        return $this->rows($qb)[0] ?? null;
    }

    /** @return list<string> users who commented on the post before comment $beforeId */
    private function priorCommenters(int $postId, int $beforeId): array {
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct('actor_id')
            ->from('comments')
            ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('announcement')))
            ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter((string)$postId)))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
            ->andWhere($qb->expr()->lt('id', $qb->createNamedParameter($beforeId, IQueryBuilder::PARAM_INT)));
        return array_map(static fn(array $r): string => (string)$r['actor_id'], $this->rows($qb));
    }

    private function maxId(string $table, string $column, ?string $objectType): int {
        $qb = $this->db->getQueryBuilder();
        $qb->select($qb->func()->max($column))->from($table);
        if ($objectType !== null) {
            $qb->where($qb->expr()->eq('object_type', $qb->createNamedParameter($objectType)));
        }
        $r = $qb->executeQuery();
        $v = $r->fetchOne();
        $r->closeCursor();
        return (int)($v ?: 0);
    }

    private function displayName(string $uid): string {
        return $this->users->get($uid)?->getDisplayName() ?? $uid;
    }

    public function projectUrl(int $id): string {
        return $this->links->projectUrl($id);
    }

    public function postUrl(int $projectId, int $postId): string {
        return $this->links->postUrl($projectId, $postId);
    }

    /** Unix time of a UTC datetime column value (string or DateTime). */
    private function ts(mixed $raw): ?int {
        if ($raw instanceof \DateTimeInterface) {
            return $raw->getTimestamp();
        }
        if (!is_string($raw) || $raw === '') {
            return null;
        }
        try {
            return (new \DateTimeImmutable($raw, new \DateTimeZone('UTC')))->getTimestamp();
        } catch (\Exception) {
            return null;
        }
    }

    /** @return list<array<string, mixed>> */
    private function rows(IQueryBuilder $qb): array {
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();
        return $rows;
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\Comments\ICommentsManager;
use OCA\ProjectHub\Controller\HomeController;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IGroupManager;
use OCP\IURLGenerator;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Notification\IManager as NotificationManager;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * Message Board, backed by Announcement Center. Each public method assumes the
 * caller already passed ProjectAccessService::requireMember().
 *
 * Reads are ProjectHub's own query, never Manager::getAnnouncements(): that one
 * shows every announcement to Announcement Center admins. Here a post is
 * visible only through announcements_map rows whose gid is in
 * BoardPolicy::readableGroups(project groups, caller groups).
 * Writes go through Manager::announce() so group links and the notification
 * job are created exactly as the AC app does; Manager is not an OCP API, so
 * every use is guarded and a failure is reported as board_unavailable.
 */
class BoardService {

    public const APP = 'projecthub';
    public const NOTIFY_OBJECT = 'board_post';

    public function __construct(
        private IDBConnection $db,
        private IGroupManager $groups,
        private IUserManager $users,
        private ICommentsManager $comments,
        private NotificationManager $notifications,
        private IURLGenerator $urlGenerator,
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
        private GroupOptionsService $groupOptions,
        private EmailLevelProvider $levels,
        private IConfig $config,
    ) {
    }

    public function isInstalled(): bool {
        return class_exists('OCA\\AnnouncementCenter\\Manager');
    }

    /** In-app link to a post: the shell's /p/{id}/board/{postId} route. */
    public function postUrl(int $projectId, int $postId): string {
        return $this->projectUrl($projectId) . '/board/' . $postId;
    }

    public function projectUrl(int $projectId): string {
        try {
            return $this->urlGenerator->linkToRoute('projecthub.project.show', ['id' => $projectId]);
        } catch (\Throwable) {
            return \OC::$WEBROOT . '/index.php/apps/projecthub/p/' . $projectId;
        }
    }

    /**
     * @return array{available:bool, posts?:list<array>, total?:int, canPost?:bool}
     */
    public function list(string $uid, array $c, int $limit = 3, int $before = 0): array {
        $groups = $this->readable($uid, $c);
        if (!$this->isInstalled() || $this->projectGroups($c) === []) {
            return ['available' => false];
        }
        $limit = max(1, min(50, $limit));
        if ($groups === []) {
            return ['available' => true, 'posts' => [], 'total' => 0, 'canPost' => false];
        }

        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['a.announcement_id', 'a.announcement_time', 'a.announcement_user', 'a.announcement_subject', 'a.announcement_plain_message', 'a.allow_comments'])
            ->from('announcements', 'a')
            ->innerJoin('a', 'announcements_map', 'm', $qb->expr()->eq('m.announcement_id', 'a.announcement_id'))
            ->where($qb->expr()->in('m.gid', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)));
        if ($before > 0) {
            // Keyset on the same (time, id) order the list is sorted by. Imported
            // posts get ids in import order, not date order, so an id-only cursor
            // would skip or repeat older posts.
            $tq = $this->db->getQueryBuilder();
            $tq->select('announcement_time')->from('announcements')
                ->where($tq->expr()->eq('announcement_id', $tq->createNamedParameter($before, IQueryBuilder::PARAM_INT)));
            $tr = $tq->executeQuery();
            $bt = $tr->fetchOne();
            $tr->closeCursor();
            if ($bt !== false && $bt !== null) {
                $bt = (int)$bt;
                $qb->andWhere($qb->expr()->orX(
                    $qb->expr()->lt('a.announcement_time', $qb->createNamedParameter($bt, IQueryBuilder::PARAM_INT)),
                    $qb->expr()->andX(
                        $qb->expr()->eq('a.announcement_time', $qb->createNamedParameter($bt, IQueryBuilder::PARAM_INT)),
                        $qb->expr()->lt('a.announcement_id', $qb->createNamedParameter($before, IQueryBuilder::PARAM_INT)),
                    ),
                ));
            }
        }
        $qb->orderBy('a.announcement_time', 'DESC')->addOrderBy('a.announcement_id', 'DESC')->setMaxResults($limit);
        $rows = $this->fetchAll($qb);

        $posts = [];
        foreach ($rows as $row) {
            $posts[] = $this->summary($row, (int)$c['id']);
        }
        return [
            'available' => true,
            'posts' => $posts,
            'total' => $this->countVisible($groups),
            'canPost' => $this->canContribute($uid, $c),
            'draft' => $this->readDraft($uid, (int)$c['id']) !== null,
        ];
    }

    /**
     * The caller's unsent new post for this project, or null.
     *
     * @return array{draft:?array}
     * @throws BoardException
     */
    public function draft(string $uid, array $c): array {
        $this->requireContributor($uid, $c);
        return ['draft' => $this->readDraft($uid, (int)$c['id'])];
    }

    /**
     * Save (or, when empty, clear) the caller's draft. One per person per project; it is private
     * to them and is removed when they post.
     *
     * @param list<mixed> $picked
     * @return array{draft:?array}
     * @throws BoardException
     */
    public function saveDraft(string $uid, array $c, string $subject, string $message, string $audience, array $picked): array {
        $this->requireContributor($uid, $c);
        $draft = BoardPolicy::normalizeDraft(
            ['subject' => $subject, 'message' => $message, 'audience' => $audience, 'picked' => array_values($picked)],
            time(),
        );
        $key = BoardPolicy::draftKey((int)$c['id']);
        if ($draft === null) {
            $this->config->deleteUserValue($uid, self::APP, $key);
        } else {
            $this->config->setUserValue($uid, self::APP, $key, json_encode($draft, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
        }
        return ['draft' => $draft];
    }

    private function readDraft(string $uid, int $projectId): ?array {
        $raw = $this->config->getUserValue($uid, self::APP, BoardPolicy::draftKey($projectId), '');
        if ($raw === '') {
            return null;
        }
        try {
            return BoardPolicy::normalizeDraft(json_decode($raw, true, 8, JSON_THROW_ON_ERROR), 0);
        } catch (\JsonException) {
            return null;
        }
    }

    /**
     * @return array{post:array, comments:list<array>}
     * @throws BoardException 404 when the post is not visible to the caller
     */
    public function get(string $uid, array $c, int $postId): array {
        $row = $this->visibleRow($uid, $c, $postId);
        $comments = [];
        if ((int)$row['allow_comments'] === 1) {
            foreach ($this->comments->getForObject('announcement', (string)$postId, 200) as $comment) {
                $comments[] = [
                    'id' => (int)$comment->getId(),
                    'author' => $this->person($comment->getActorId()),
                    'ts' => $comment->getCreationDateTime()->getTimestamp(),
                    'text' => $comment->getMessage(),
                ];
            }
            // oldest first
            usort($comments, static fn(array $a, array $b): int => $a['ts'] <=> $b['ts'] ?: $a['id'] <=> $b['id']);
        }
        $this->dismiss($uid, $postId);
        $post = $this->summary($row, (int)$c['id']);
        $post['body'] = (string)$row['announcement_plain_message'];
        $post['commentsAllowed'] = (int)$row['allow_comments'] === 1;
        $post['canDelete'] = (string)$row['announcement_user'] === $uid
            && $this->canContribute($uid, $c);
        return ['post' => $post, 'comments' => $comments];
    }

    /**
     * The "Notify" control of the post form (spec §5.6): the project's members
     * the author may pick, how many get every update anyway, and whether this
     * author may choose "Everyone in {Group}" (chairs and admins only).
     *
     * @return array{members:list<array{uid:string, displayName:string}>, activeCount:int, immediateCount:int, canNotifyEveryone:bool, groupName:string}
     * @throws BoardException
     */
    public function notifyOptions(string $uid, array $c): array {
        if (!$this->isInstalled() || $this->projectGroups($c) === []) {
            throw new BoardException('board_unavailable', 503);
        }
        $this->requireContributor($uid, $c);
        $id = (int)$c['id'];
        $members = [];
        $immediate = 0;
        foreach ($this->memberUsers($c) as $memberUid => $name) {
            if ($memberUid === $uid) {
                continue;
            }
            $members[] = ['uid' => $memberUid, 'displayName' => $name];
            if (!$this->levels->globalOff($memberUid) && $this->levels->effective($memberUid, $id) === EmailLevelProvider::IMMEDIATE) {
                $immediate++;
            }
        }
        usort($members, static fn(array $a, array $b): int => strcasecmp($a['displayName'], $b['displayName']) ?: strcmp($a['uid'], $b['uid']));
        $activeCount = count(array_filter($this->activeUids($c), static fn(string $u): bool => $u !== $uid));
        return [
            'members' => $members,
            'activeCount' => $activeCount,
            'immediateCount' => $immediate,
            'canNotifyEveryone' => BoardRecipientPolicy::canNotifyEveryone($this->tierFor($uid, $c)),
            'groupName' => (string)$c['name'],
        ];
    }

    /**
     * @param list<mixed> $notifyUids project members the author wants emailed now (spec §5.6)
     * @param bool $notifyEveryone "Everyone in {Group}": chairs and admins only (older clients)
     * @param string $audience 'active' | 'specific' (BoardRecipientPolicy::AUDIENCE_*); '' = older clients
     * @return array{post:array}
     * @throws BoardException
     */
    public function post(string $uid, array $c, string $subject, string $message, array $notifyUids = [], bool $notifyEveryone = false, string $audience = ''): array {
        $subject = BoardPolicy::clean($subject);
        $message = BoardPolicy::clean($message);
        $invalid = BoardPolicy::validatePost($subject, $message);
        if ($invalid !== null) {
            throw new BoardException($invalid, 400);
        }
        $projectGroups = $this->projectGroups($c);
        if (!$this->isInstalled() || $projectGroups === []) {
            throw new BoardException('board_unavailable', 503);
        }
        if (BoardPolicy::readableGroups($projectGroups, $this->callerGroups($uid)) === []) {
            throw new BoardException('not_in_project_group', 403);
        }
        $this->requireContributor($uid, $c);
        if ($audience !== '') {
            $aud = BoardRecipientPolicy::audienceRows($audience, $notifyUids, array_keys($this->memberUsers($c)), $this->activeUids($c), $uid);
            if ($aud['error'] !== null) {
                throw new BoardException($aud['error'], 400);
            }
            $rows = $aud['rows'];
        } else {
            $picks = BoardRecipientPolicy::picks(
                $notifyUids, $notifyEveryone, array_keys($this->memberUsers($c)), $uid, $this->tierFor($uid, $c),
            );
            if ($picks['error'] !== null) {
                throw new BoardException($picks['error'], $picks['error'] === 'notify_everyone_forbidden' ? 403 : 400);
            }
            $rows = $picks['toEveryone'] ? [BoardRecipientPolicy::EVERYONE] : $picks['uids'];
        }

        try {
            $manager = Server::get('OCA\\AnnouncementCenter\\Manager');
            $announcement = $manager->announce(
                $subject, $message, $message, $uid, time(), $projectGroups, true,
                BoardPolicy::notificationTypes(), null, null,
            );
            $id = (int)$announcement->getId();
        } catch (\InvalidArgumentException) {
            throw new BoardException('subject_too_long', 400);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: announcement post failed: ' . $e->getMessage(), ['exception' => $e]);
            throw new BoardException('board_unavailable', 503);
        }
        $this->savePicks($id, $rows);
        $this->config->deleteUserValue($uid, self::APP, BoardPolicy::draftKey((int)$c['id']));
        return ['post' => $this->get($uid, $c, $id)['post']];
    }

    /**
     * @return array{comment:array}
     * @throws BoardException
     */
    public function comment(string $uid, array $c, int $postId, string $text): array {
        return $this->writeComment($uid, $c, $postId, $text, '', false);
    }

    /**
     * A comment posted on the user's behalf from an email reply (spec WP 3-A).
     * The same checks as the web form, except that the contributor tier is
     * always enforced (observers may read and receive, not reply), and the
     * suffix counts toward the length limit before the check, so a reply
     * that passes validation can never throw when core saves it. The caller has already resolved $c through the user's own
     * Collectives list.
     *
     * @return array{comment:array}
     * @throws BoardException
     */
    public function commentAs(string $uid, array $c, int $postId, string $text, string $suffix): array {
        return $this->writeComment($uid, $c, $postId, $text, $suffix, true);
    }

    /** @return array{comment:array} */
    private function writeComment(string $uid, array $c, int $postId, string $text, string $suffix, bool $alwaysTiered): array {
        $text = BoardPolicy::clean($text);
        $invalid = BoardPolicy::validateComment($text, $suffix);
        if ($invalid !== null) {
            throw new BoardException($invalid, 400);
        }
        $text .= $suffix;
        $row = $this->visibleRow($uid, $c, $postId);
        if ($alwaysTiered) {
            if (!BoardRecipientPolicy::mayReply($this->projectGroups($c), $this->callerGroups($uid), $this->isInstanceAdmin($uid))) {
                throw new BoardException('project_read_only', 403);
            }
        } else {
            $this->requireContributor($uid, $c);
        }
        if ((int)$row['allow_comments'] !== 1) {
            throw new BoardException('comments_closed', 409);
        }

        $prior = [];
        foreach ($this->comments->getForObject('announcement', (string)$postId, 500) as $existing) {
            if ($existing->getActorType() === 'users') {
                $prior[] = $existing->getActorId();
            }
        }

        $comment = $this->comments->create('users', $uid, 'announcement', (string)$postId);
        $comment->setMessage($text);
        $comment->setVerb('comment');
        $this->comments->save($comment);

        $this->notifyRecipients(
            BoardPolicy::recipients((string)$row['announcement_user'], $prior, $uid),
            $uid, $c, $row, $text,
        );

        return ['comment' => [
            'id' => (int)$comment->getId(),
            'author' => $this->person($uid),
            'ts' => $comment->getCreationDateTime()->getTimestamp(),
            'text' => $text,
        ]];
    }

    /** @throws BoardException */
    public function delete(string $uid, array $c, int $postId): void {
        $row = $this->visibleRow($uid, $c, $postId);
        $this->requireContributor($uid, $c);
        if ((string)$row['announcement_user'] !== $uid) {
            throw new BoardException('not_author', 403);
        }
        try {
            Server::get('OCA\\AnnouncementCenter\\Manager')->delete($postId);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: announcement delete failed: ' . $e->getMessage(), ['exception' => $e]);
            throw new BoardException('board_unavailable', 503);
        }
        $this->savePicks($postId, []);
    }

    /**
     * Replace a post's author-chosen recipients. A failure never undoes the
     * post: it is logged and the post goes to the usual recipients only.
     *
     * @param list<string> $uids
     */
    private function savePicks(int $postId, array $uids): void {
        try {
            $qb = $this->db->getQueryBuilder();
            $qb->delete('projecthub_post_notify')
                ->where($qb->expr()->eq('post_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)))
                ->executeStatement();
            foreach ($uids as $pick) {
                $qb = $this->db->getQueryBuilder();
                $qb->insert('projecthub_post_notify')->values([
                    'post_id' => $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT),
                    'uid' => $qb->createNamedParameter($pick),
                    'created_at' => $qb->createNamedParameter(time(), IQueryBuilder::PARAM_INT),
                ])->executeStatement();
            }
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: saving post email picks failed: ' . $e->getMessage(), ['exception' => $e]);
        }
    }

    /**
     * Enabled users of the project's groups, plus global admins unless the
     * project is private (they are emailed through the same route, see
     * BoardRecipientPolicy::isMember).
     *
     * @return array<string, string> uid => display name
     */
    private function memberUsers(array $c): array {
        $private = in_array((int)$c['id'], HomeController::parseIdList($this->config->getAppValue(self::APP, 'private_projects', '')), true);
        $gids = $this->projectGroups($c);
        if (!$private) {
            $gids[] = GlobalAdmins::group();
        }
        $out = [];
        foreach ($gids as $gid) {
            foreach ($this->groups->get($gid)?->getUsers() ?? [] as $user) {
                if ($user instanceof IUser && $user->isEnabled()) {
                    $out[$user->getUID()] = $user->getDisplayName();
                }
            }
        }
        return $out;
    }

    /** @return list<string> enabled members of the project's tier-active-<slug> group (chairs are in it too) */
    private function activeUids(array $c): array {
        $active = WorkingGroupRolePolicy::activeGroup(MembersService::pickGroup($this->projectGroups($c)));
        $out = [];
        foreach (($active === null ? null : $this->groups->get($active))?->getUsers() ?? [] as $user) {
            if ($user instanceof IUser && $user->isEnabled()) {
                $out[] = $user->getUID();
            }
        }
        // Global admins are active in every project (owner, 2026-12-08).
        if ($active !== null) {
            foreach (MembersService::globalAdminRows($this->groups) as $row) {
                $out[] = $row['uid'];
            }
        }
        return array_values(array_unique($out));
    }

    private function tierFor(string $uid, array $c): string {
        $callerGroups = $this->callerGroups($uid);
        return WorkingGroupRolePolicy::tierFor(
            $this->isInstanceAdmin($uid),
            $callerGroups,
            MembersService::pickGroup($this->projectGroups($c)),
        );
    }

    /**
     * Each recipient is re-checked against the post's own groups so a user who
     * left the project since commenting is not notified about it.
     *
     * @param list<string> $recipients
     */
    private function notifyRecipients(array $recipients, string $actor, array $c, array $row, string $text): void {
        $postId = (int)$row['announcement_id'];
        $postGroups = $this->postGroups($postId);
        $projectGroups = $this->projectGroups($c);
        foreach ($recipients as $rcpt) {
            if ($this->users->get($rcpt) === null) {
                continue;
            }
            // Per-user group option: 'off' never notifies, 'mentions'
            // only when this comment is a direct reply to the recipient's own post.
            $level = $this->groupOptions->notifyLevel($rcpt, (int)$c['id']);
            if (!GroupOptionsPolicy::shouldNotify($level, $rcpt, (string)$row['announcement_user'])) {
                continue;
            }
            $scope = BoardPolicy::readableGroups(array_values(array_intersect($projectGroups, $postGroups)), $this->callerGroups($rcpt));
            if ($scope === []) {
                continue;
            }
            try {
                $n = $this->notifications->createNotification();
                $n->setApp(self::APP)
                    ->setUser($rcpt)
                    ->setDateTime(new \DateTime())
                    ->setObject(self::NOTIFY_OBJECT, (string)$postId)
                    ->setSubject('board_comment', [
                        'actor' => $actor,
                        'project' => (int)$c['id'],
                        'subject' => (string)$row['announcement_subject'],
                        'excerpt' => BoardPolicy::excerpt($text, 120),
                    ]);
                $this->notifications->notify($n);
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: comment notification failed: ' . $e->getMessage(), ['exception' => $e]);
            }
        }
    }

    private function dismiss(string $uid, int $postId): void {
        try {
            $n = $this->notifications->createNotification();
            $n->setApp(self::APP)->setUser($uid)->setObject(self::NOTIFY_OBJECT, (string)$postId);
            $this->notifications->markProcessed($n);
        } catch (\Throwable) {
            // best effort
        }
    }

    /** @return list<string> */
    private function projectGroups(array $c): array {
        return $this->resolver->groupsFor((int)$c['id']);
    }

    /** @return list<string> */
    private function callerGroups(string $uid): array {
        $user = $this->users->get($uid);
        return $user === null ? [] : array_values($this->groups->getUserGroupIds($user));
    }

    /** @return list<string> */
    private function readable(string $uid, array $c): array {
        $projectGroups = $this->projectGroups($c);
        $callerGroups = $this->callerGroups($uid);
        if ($this->groups->isAdmin($uid) || GlobalAdmins::isMember($callerGroups)) {
            return $projectGroups;
        }
        return BoardPolicy::readableGroups($projectGroups, $callerGroups);
    }

    /**
     * Posting and commenting on the web board: active members, chairs and global admins only,
     * always (owner decision 2026-12-02). Observers read. This no longer follows the global
     * `tier_enforcement` switch, which stays off for Talk; it matches the email-reply rule.
     */
    private function canContribute(string $uid, array $c): bool {
        return BoardPolicy::canContribute(
            $this->projectGroups($c),
            $this->callerGroups($uid),
            $this->isInstanceAdmin($uid),
            true,
        );
    }

    /**
     * Membership of the local `admin` group itself (the break-glass account), like BoardEventFeed.
     * Only the break-glass `admin` group. Global admins pass the gates through GlobalAdmins
     * (org-admins) instead. (Until 2026-12-02 IGroupManager::isAdmin() was true for every
     * site-admins silo admin, which is why this check never used it.)
     */
    private function isInstanceAdmin(string $uid): bool {
        return in_array('admin', $this->callerGroups($uid), true);
    }

    private function requireContributor(string $uid, array $c): void {
        if (!$this->canContribute($uid, $c)) {
            throw new BoardException('project_read_only', 403);
        }
    }

    /** @return list<string> gids linked to one announcement */
    private function postGroups(int $postId): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('gid')->from('announcements_map')
            ->where($qb->expr()->eq('announcement_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)));
        return array_map(static fn(array $r): string => (string)$r['gid'], $this->fetchAll($qb));
    }

    /**
     * @return array<string, mixed>
     * @throws BoardException 404: absent and not-visible are indistinguishable
     */
    private function visibleRow(string $uid, array $c, int $postId): array {
        $groups = $this->readable($uid, $c);
        if (!$this->isInstalled() || $groups === []) {
            throw new BoardException('not_found', 404);
        }
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['a.announcement_id', 'a.announcement_time', 'a.announcement_user', 'a.announcement_subject', 'a.announcement_plain_message', 'a.allow_comments'])
            ->from('announcements', 'a')
            ->innerJoin('a', 'announcements_map', 'm', $qb->expr()->eq('m.announcement_id', 'a.announcement_id'))
            ->where($qb->expr()->eq('a.announcement_id', $qb->createNamedParameter($postId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->in('m.gid', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)))
            ->setMaxResults(1);
        $rows = $this->fetchAll($qb);
        if ($rows === []) {
            throw new BoardException('not_found', 404);
        }
        return $rows[0];
    }

    /** @param list<string> $groups */
    private function countVisible(array $groups): int {
        $qb = $this->db->getQueryBuilder();
        $qb->select($qb->createFunction('COUNT(DISTINCT m.announcement_id) AS n'))
            ->from('announcements_map', 'm')
            ->where($qb->expr()->in('m.gid', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)));
        $r = $qb->executeQuery();
        $n = (int)$r->fetchOne();
        $r->closeCursor();
        return $n;
    }

    /** @return array<string, mixed> */
    private function summary(array $row, int $projectId): array {
        $id = (int)$row['announcement_id'];
        $comments = null;
        if ((int)$row['allow_comments'] === 1) {
            $comments = $this->comments->getNumberOfCommentsForObject('announcement', (string)$id);
        }
        return [
            'id' => $id,
            'subject' => (string)$row['announcement_subject'],
            'excerpt' => BoardPolicy::excerpt((string)$row['announcement_plain_message']),
            'author' => $this->person((string)$row['announcement_user']),
            'ts' => (int)$row['announcement_time'],
            'comments' => $comments,
            'url' => $this->postUrl($projectId, $id),
        ];
    }

    /** @return array{uid:string, displayName:string} */
    private function person(string $uid): array {
        $u = $this->users->get($uid);
        return ['uid' => $uid, 'displayName' => $u !== null ? $u->getDisplayName() : $uid];
    }

    /** @return list<array<string, mixed>> */
    private function fetchAll(IQueryBuilder $qb): array {
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();
        return $rows;
    }
}

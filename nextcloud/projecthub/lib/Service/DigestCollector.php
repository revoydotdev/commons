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
use Psr\Log\LoggerInterface;

/**
 * Daily digest collector (spec project-notifications §4, WP 1-B). Called by
 * the portal over the HMAC-authenticated loopback API; never by a browser.
 *
 * Security model (spec risk R3). The collector never adopts the member's
 * session and never calls another app's prepare()/view code. Every item is
 * read straight from the source tables and kept only when it passes this
 * collector's own gates, evaluated now, for this uid:
 *
 *   1. the user exists, is enabled and has not turned group email off;
 *   2. the project is in the user's own Collectives list
 *      (CollectivesAdapter::listForUser, i.e. circle membership of this uid)
 *      and is not archived;
 *   3. per source: Board posts and comments only through announcements_map
 *      rows whose gid is a project group the user is in (global admins and
 *      instance admins: every project group, as BoardService does); Talk only
 *      when the user is a current attendee of the project room, never a
 *      public_room.* room; Deck only for cards on the project's boards and,
 *      except mentions, cards assigned to the user; calendar only from the
 *      user's own dav activity rows on the project's calendar;
 *   4. the project's effective email level (EmailLevelProvider) allows the
 *      item in the digest (DigestPolicy::keep).
 *
 * Items are windowed to [from, to) (DigestPolicy::window: 72 h cap,
 * email.since). Notification-backed items also need an id above both the
 * caller's cursor and oc_notifications_settings.last_send_id, so nothing
 * Nextcloud's own mailer already sent is repeated (spec §3).
 */
class DigestCollector {

    public const APP = 'projecthub';

    /** @var array<string, string> */
    private array $names = [];

    public function __construct(
        private IDBConnection $db,
        private IConfig $config,
        private IUserManager $users,
        private IGroupManager $groups,
        private PublicLinks $links,
        private LoggerInterface $logger,
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private CategoryService $categories,
        private EmailLevelProvider $levels,
    ) {
    }

    /**
     * Uids to enqueue a digest for. $hour filters on email.digest_hour
     * (default 7); null returns every eligible user.
     *
     * @return list<string>
     */
    public function recipients(?int $hour): array {
        $out = [];
        foreach ($this->candidateUids() as $uid) {
            $user = $this->users->get($uid);
            if ($user === null || !$user->isEnabled() || $this->levels->globalOff($uid)) {
                continue;
            }
            if ($hour !== null && DigestPolicy::digestHour($this->config->getUserValue($uid, self::APP, 'email.digest_hour', '')) !== $hour) {
                continue;
            }
            $levels = [];
            foreach ($this->memberProjects($uid) as $c) {
                $levels[] = $this->levels->effective($uid, (int)$c['id']);
            }
            if (DigestPolicy::eligible(false, $levels)) {
                $out[] = $uid;
            }
        }
        sort($out, SORT_STRING);
        return $out;
    }

    /**
     * Everything for one user's digest in [from, to).
     *
     * @return array<string, mixed>
     * @throws \InvalidArgumentException for an invalid window
     */
    public function collect(string $uid, int $from, int $to, int $notificationAfter = 0): array {
        $user = $this->users->get($uid);
        if ($user === null) {
            return ['uid' => $uid, 'skip' => 'no_user', 'items' => []];
        }
        if (!$user->isEnabled()) {
            return ['uid' => $uid, 'skip' => 'disabled_user', 'items' => []];
        }
        if ($this->levels->globalOff($uid)) {
            return ['uid' => $uid, 'skip' => 'global_off', 'items' => []];
        }
        $email = (string)($user->getEMailAddress() ?? '');
        if ($email === '') {
            return ['uid' => $uid, 'skip' => 'no_email', 'items' => []];
        }
        $since = (int)$this->config->getUserValue($uid, self::APP, 'email.since', '0');
        $window = DigestPolicy::window($from, $to, time(), $since);
        if (is_string($window)) {
            throw new \InvalidArgumentException($window);
        }

        $callerGroups = array_values($this->groups->getUserGroupIds($user));
        $instanceAdmin = $this->groups->isAdmin($uid);
        $allGroups = $instanceAdmin || GlobalAdmins::isMember($callerGroups);
        $privateIds = HomeController::parseIdList($this->config->getAppValue(self::APP, 'private_projects', ''));
        $ignore = DigestPolicy::ignoreUids($this->config->getAppValue(self::APP, 'notify_ignore_uids', ''));

        // Gate 2 + 4: current member, not archived, level that can contribute.
        $ctx = [];
        $projects = [];
        foreach ($this->memberProjects($uid) as $c) {
            $id = (int)$c['id'];
            $level = $this->levels->effective($uid, $id);
            if (!DigestPolicy::contributes($level)) {
                continue;
            }
            $groups = $this->resolver->groupsFor($id);
            $ctx[$id] = [
                'c' => $c,
                'level' => $level,
                'readable' => $allGroups ? $groups : BoardPolicy::readableGroups($groups, $callerGroups),
            ];
            $observing = !BoardPolicy::canContribute($groups, $callerGroups, $instanceAdmin, true);
            $projects[] = [
                'id' => $id,
                'name' => (string)$c['name'],
                'category' => $this->categories->categoryFor((string)$c['name'], $this->categories->overrideFor($id)),
                'private' => in_array($id, $privateIds, true),
                'level' => $level,
                'observing' => $observing,
                'url' => $this->projectUrl($id),
                // Observers get "I'd like to participate": the project page, same link as the reply notice.
                'participateUrl' => $observing ? $this->projectUrl($id) : null,
            ];
        }
        $leadIds = HomeController::parseIdList($this->config->getAppValue(self::APP, 'lead_projects', ''));
        $projects = DigestPolicy::orderProjects($projects, $this->categories->keys(), $leadIds);
        $labels = [];
        foreach ($this->categories->all() as $cat) {
            $labels[$cat['key']] = $cat['label'];
        }
        foreach ($projects as &$p) {
            $p['categoryLabel'] = $labels[$p['category']] ?? '';
        }
        unset($p);

        $lastSendId = $this->nativeLastSendId($uid);
        $notifications = [];
        $maxNotificationId = max(0, $notificationAfter);
        $errors = [];
        try {
            $notifications = $this->notifications($uid, $window, $lastSendId, $notificationAfter, $maxNotificationId);
        } catch (\Throwable $e) {
            $errors[] = $this->fail('notifications', $e);
        }

        $items = [];
        $sources = [
            'board' => fn() => $this->boardItems($uid, $ctx, $window, $ignore),
            'talk' => fn() => $this->talkItems($uid, $ctx, $window, $ignore, $notifications),
            'deck' => fn() => $this->deckItems($uid, $ctx, $window, $ignore, $notifications),
            'calendar' => fn() => $this->calendarItems($uid, $email, $ctx, $window, $ignore),
        ];
        foreach ($sources as $name => $source) {
            try {
                array_push($items, ...$source());
            } catch (\Throwable $e) {
                $errors[] = $this->fail($name, $e);
            }
        }

        // Gate 4: the level decides per item.
        $items = array_values(array_filter($items, static fn(array $it): bool =>
            isset($ctx[$it['projectId']]) && DigestPolicy::keep($ctx[$it['projectId']]['level'], $it['kind'], $it['personal'])));
        $items = DigestPolicy::sortItems(DigestPolicy::dedupe($items), array_column($projects, 'id'));
        [$items, $truncated] = DigestPolicy::cap($items);

        // Only groups that have something to say are rendered.
        $withItems = array_fill_keys(array_column($items, 'projectId'), true);
        $projects = array_values(array_filter($projects, static fn(array $p): bool => isset($withItems[$p['id']])));

        return [
            'uid' => $uid,
            'email' => $email,
            'displayName' => $user->getDisplayName(),
            'timezone' => $this->config->getUserValue($uid, 'core', 'timezone', '') ?: 'America/New_York',
            'language' => $this->config->getUserValue($uid, 'core', 'lang', '') ?: 'en',
            'personalNow' => $this->config->getUserValue($uid, self::APP, 'email.personal_now', '1') !== '0',
            'window' => $window,
            'projects' => $projects,
            'items' => $items,
            'counts' => [
                'items' => count($items),
                'personal' => count(array_filter($items, static fn(array $it): bool => $it['personal'])),
                'projects' => count($projects),
            ],
            'truncated' => $truncated,
            'maxNotificationId' => $maxNotificationId,
            'errors' => $errors,
        ];
    }

    /**
     * The one-click unsubscribe write path (spec §2.7) and a read for the
     * confirmation page. Writes only email.global / email.<id>; the
     * effective level (tier floors, clamps) stays EmailLevelProvider's job,
     * so an active member's stored `off` reads back as `digest`.
     *
     * @return array<string, mixed>
     */
    public function preferences(string $uid, string $action, string $scope): array {
        $user = $this->users->get($uid);
        if ($user === null) {
            return ['ok' => false, 'reason' => 'no_user'];
        }
        if ($scope === '*') {
            if ($action === 'unsubscribe') {
                $this->config->setUserValue($uid, self::APP, 'email.global', 'off');
            } elseif ($action !== 'get') {
                return ['ok' => false, 'reason' => 'bad_action'];
            }
            return ['ok' => true, 'scope' => '*', 'applied' => $action !== 'get', 'globalOff' => $this->levels->globalOff($uid)];
        }
        if (!ctype_digit($scope)) {
            return ['ok' => false, 'reason' => 'bad_scope'];
        }
        $id = (int)$scope;
        $project = null;
        foreach ($this->memberProjects($uid) as $c) {
            if ((int)$c['id'] === $id) {
                $project = $c;
                break;
            }
        }
        if ($project === null) {
            // Not (or no longer) a member: nothing to change and nothing to reveal.
            return ['ok' => true, 'scope' => $scope, 'applied' => false, 'reason' => 'not_member', 'globalOff' => $this->levels->globalOff($uid)];
        }
        $value = match ($action) {
            'unsubscribe' => EmailLevelProvider::OFF,
            'digest' => EmailLevelProvider::DIGEST,
            'get' => null,
            default => false,
        };
        if ($value === false) {
            return ['ok' => false, 'reason' => 'bad_action'];
        }
        if ($value !== null) {
            $this->config->setUserValue($uid, self::APP, 'email.' . $id, $value);
        }
        return [
            'ok' => true,
            'scope' => $scope,
            'applied' => $value !== null,
            'project' => ['id' => $id, 'name' => (string)$project['name']],
            'level' => $this->levels->effective($uid, $id),
            'globalOff' => $this->levels->globalOff($uid),
        ];
    }

    // ---------------------------------------------------------------- sources

    /** @return list<array<string, mixed>> */
    private function boardItems(string $uid, array $ctx, array $window, array $ignore): array {
        if (!class_exists('OCA\\AnnouncementCenter\\Manager')) {
            return [];
        }
        $items = [];
        $comments = $this->boardCommentsInWindow($window);
        foreach ($ctx as $id => $p) {
            if ($p['readable'] === []) {
                continue;
            }
            $lastVisit = (int)$this->config->getUserValue($uid, self::APP, 'lastVisit.' . $id, '0');

            $qb = $this->db->getQueryBuilder();
            $qb->selectDistinct(['a.announcement_id', 'a.announcement_time', 'a.announcement_user', 'a.announcement_subject', 'a.announcement_plain_message', 'a.announcement_not_types'])
                ->from('announcements', 'a')
                ->innerJoin('a', 'announcements_map', 'm', $qb->expr()->eq('m.announcement_id', 'a.announcement_id'))
                ->where($qb->expr()->in('m.gid', $qb->createNamedParameter($p['readable'], IQueryBuilder::PARAM_STR_ARRAY)))
                ->andWhere($qb->expr()->gte('a.announcement_time', $qb->createNamedParameter($window['from'], IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->lt('a.announcement_time', $qb->createNamedParameter($window['to'], IQueryBuilder::PARAM_INT)))
                ->setMaxResults(200);
            foreach ($this->rows($qb) as $row) {
                $author = (string)$row['announcement_user'];
                $ts = (int)$row['announcement_time'];
                // Own posts, service accounts, posts already read, and posts
                // Announcement Center itself emailed (email bit 4) stay out.
                if ($author === $uid || in_array($author, $ignore, true) || $ts <= $lastVisit
                    || (((int)($row['announcement_not_types'] ?? 0)) & 4) !== 0) {
                    continue;
                }
                $postId = (int)$row['announcement_id'];
                $items[] = [
                    'key' => 'board_post:' . $postId,
                    'kind' => DigestPolicy::KIND_BOARD_POST,
                    'projectId' => $id,
                    'personal' => false,
                    'ts' => $ts,
                    'actor' => $this->person($author),
                    'title' => (string)$row['announcement_subject'],
                    'snippet' => DigestPolicy::snippet(BoardPolicy::plainText((string)$row['announcement_plain_message'])),
                    'url' => $this->postUrl($id, $postId),
                    'postId' => $postId,
                ];
            }

            if ($comments === []) {
                continue;
            }
            $posts = $this->visiblePosts(array_keys($comments), $p['readable']);
            if ($posts === []) {
                continue;
            }
            $firstOwn = $this->firstOwnComment($uid, array_keys($posts));
            foreach ($posts as $postId => $post) {
                foreach ($comments[$postId] as $cm) {
                    $actor = (string)$cm['actor_id'];
                    $ts = $this->ts($cm['creation_timestamp']);
                    if ($actor === $uid || in_array($actor, $ignore, true) || $ts === null || $ts <= $lastVisit) {
                        continue;
                    }
                    $commentId = (int)$cm['id'];
                    $prior = isset($firstOwn[$postId]) && $firstOwn[$postId] < $commentId ? [$uid] : [];
                    $items[] = [
                        'key' => 'board_comment:' . $commentId,
                        'kind' => DigestPolicy::KIND_BOARD_COMMENT,
                        'projectId' => $id,
                        'personal' => DigestPolicy::commentPersonal($uid, (string)$post['announcement_user'], $prior),
                        'ts' => $ts,
                        'actor' => $this->person($actor),
                        'title' => (string)$post['announcement_subject'],
                        'snippet' => DigestPolicy::snippet((string)$cm['message']),
                        'url' => $this->postUrl($id, $postId),
                        'postId' => $postId,
                    ];
                }
            }
        }
        return $items;
    }

    /** @return array<int, list<array<string, mixed>>> post id => user comments created in the window */
    private function boardCommentsInWindow(array $window): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('id', 'actor_id', 'message', 'creation_timestamp', 'object_id')
            ->from('comments')
            ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('announcement')))
            ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment')))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
            ->andWhere($qb->expr()->gte('creation_timestamp', $qb->createNamedParameter($this->dt($window['from']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
            ->andWhere($qb->expr()->lt('creation_timestamp', $qb->createNamedParameter($this->dt($window['to']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
            ->orderBy('id', 'ASC')
            ->setMaxResults(1000);
        $out = [];
        foreach ($this->rows($qb) as $row) {
            if (ctype_digit((string)$row['object_id'])) {
                $out[(int)$row['object_id']][] = $row;
            }
        }
        return $out;
    }

    /**
     * Posts among $ids that are linked to one of $readable groups.
     *
     * @param list<int> $ids
     * @param list<string> $readable
     * @return array<int, array<string, mixed>>
     */
    private function visiblePosts(array $ids, array $readable): array {
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['a.announcement_id', 'a.announcement_user', 'a.announcement_subject'])
            ->from('announcements', 'a')
            ->innerJoin('a', 'announcements_map', 'm', $qb->expr()->eq('m.announcement_id', 'a.announcement_id'))
            ->where($qb->expr()->in('a.announcement_id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->in('m.gid', $qb->createNamedParameter($readable, IQueryBuilder::PARAM_STR_ARRAY)));
        $out = [];
        foreach ($this->rows($qb) as $row) {
            $out[(int)$row['announcement_id']] = $row;
        }
        return $out;
    }

    /** @return array<int, int> post id => id of the user's first comment on it */
    private function firstOwnComment(string $uid, array $postIds): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('object_id')->selectAlias($qb->func()->min('id'), 'first_id')
            ->from('comments')
            ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('announcement')))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
            ->andWhere($qb->expr()->eq('actor_id', $qb->createNamedParameter($uid)))
            ->andWhere($qb->expr()->in('object_id', $qb->createNamedParameter(array_map('strval', $postIds), IQueryBuilder::PARAM_STR_ARRAY)))
            ->groupBy('object_id');
        $out = [];
        foreach ($this->rows($qb) as $row) {
            $out[(int)$row['object_id']] = (int)$row['first_id'];
        }
        return $out;
    }

    /** @return list<array<string, mixed>> */
    private function talkItems(string $uid, array $ctx, array $window, array $ignore, array $notifications): array {
        $public = $this->publicRoomTokens();
        $items = [];
        foreach ($ctx as $id => $p) {
            $room = $this->resolver->talkRoom($p['c']);
            if ($room === null || in_array((string)$room['token'], $public, true)) {
                continue;
            }
            $roomId = (int)$room['id'];
            $token = (string)$room['token'];

            // Participant check: no attendee row, no Talk items.
            $qb = $this->db->getQueryBuilder();
            $qb->select('last_read_message', 'last_mention_message')
                ->from('talk_attendees')
                ->where($qb->expr()->eq('room_id', $qb->createNamedParameter($roomId, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
                ->andWhere($qb->expr()->eq('actor_id', $qb->createNamedParameter($uid)))
                ->setMaxResults(1);
            $att = $this->rows($qb)[0] ?? null;
            if ($att === null) {
                continue;
            }
            $lastRead = (int)($att['last_read_message'] ?? 0);
            $url = $this->chatUrl($token);

            // Unread human messages in the window.
            $qb = $this->db->getQueryBuilder();
            $qb->select('id', 'actor_type', 'actor_id', 'creation_timestamp')
                ->from('comments')
                ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('chat')))
                ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter((string)$roomId)))
                ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment')))
                ->andWhere($qb->expr()->gt('id', $qb->createNamedParameter($lastRead, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->gte('creation_timestamp', $qb->createNamedParameter($this->dt($window['from']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
                ->andWhere($qb->expr()->lt('creation_timestamp', $qb->createNamedParameter($this->dt($window['to']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
                ->orderBy('id', 'ASC')
                ->setMaxResults(1000);
            $count = 0;
            $maxId = 0;
            $latest = 0;
            $authors = [];
            foreach ($this->rows($qb) as $m) {
                $type = (string)$m['actor_type'];
                $actor = (string)$m['actor_id'];
                if (!DigestPolicy::isHumanChatActor($type) || ($type === 'users' && ($actor === $uid || in_array($actor, $ignore, true)))) {
                    continue;
                }
                $count++;
                $maxId = max($maxId, (int)$m['id']);
                $latest = max($latest, $this->ts($m['creation_timestamp']) ?? 0);
                $name = $type === 'users' ? $this->displayName($actor) : 'a guest';
                if (!in_array($name, $authors, true)) {
                    $authors[] = $name;
                }
            }
            if ($count > 0) {
                $items[] = [
                    'key' => 'chat_unread:' . $token . ':' . $maxId,
                    'kind' => DigestPolicy::KIND_CHAT_UNREAD,
                    'projectId' => $id,
                    'personal' => false,
                    'ts' => $latest,
                    'actor' => null,
                    'title' => $count === 1 ? '1 new message' : $count . ' new messages',
                    'count' => $count,
                    'authors' => array_slice($authors, 0, 5),
                    'authorCount' => count($authors),
                    'snippet' => '',
                    'url' => $url,
                ];
            }

            // Mentions and replies: Talk's own notifications for this room, then
            // the attendee's mention marker for anything those missed.
            $mentioned = [];
            foreach ($notifications as $n) {
                if ($n['app'] !== 'spreed' || $n['object_type'] !== 'chat' || $n['object_id'] !== $token) {
                    continue;
                }
                $commentId = DigestPolicy::talkCommentId($n['message_parameters']);
                $msg = $commentId !== null ? $this->chatMessage($roomId, $commentId) : null;
                if ($commentId !== null && $msg === null) {
                    continue; // message deleted
                }
                if ($msg !== null && (string)$msg['actor_type'] === 'users' && in_array((string)$msg['actor_id'], $ignore, true)) {
                    continue;
                }
                $mentioned[$commentId ?? 0] = true;
                $items[] = $this->mentionItem($id, $url, $n['ts'], $msg, $commentId, (int)$n['id']);
            }
            $markId = (int)($att['last_mention_message'] ?? 0);
            if ($markId > $lastRead && !isset($mentioned[$markId])) {
                $msg = $this->chatMessage($roomId, $markId);
                $ts = $msg !== null ? $this->ts($msg['creation_timestamp']) : null;
                if ($msg !== null && $ts !== null && DigestPolicy::inWindow($ts, $window)
                    && !((string)$msg['actor_type'] === 'users' && ((string)$msg['actor_id'] === $uid || in_array((string)$msg['actor_id'], $ignore, true)))) {
                    $items[] = $this->mentionItem($id, $url, $ts, $msg, $markId, null);
                }
            }
        }
        return $items;
    }

    private function mentionItem(int $projectId, string $url, int $ts, ?array $msg, ?int $commentId, ?int $notificationId): array {
        $actor = null;
        if ($msg !== null) {
            $actor = (string)$msg['actor_type'] === 'users'
                ? $this->person((string)$msg['actor_id'])
                : ['uid' => null, 'displayName' => 'A guest'];
        }
        return [
            'key' => $commentId !== null ? 'chat_mention:' . $commentId : 'talk_notification:' . $notificationId,
            'kind' => DigestPolicy::KIND_CHAT_MENTION,
            'projectId' => $projectId,
            'personal' => true,
            'ts' => $ts,
            'actor' => $actor,
            'title' => 'mentioned you',
            'snippet' => $msg !== null ? DigestPolicy::snippet((string)$msg['message']) : '',
            'url' => $commentId !== null ? $url . '#message_' . $commentId : $url,
        ];
    }

    private function chatMessage(int $roomId, int $commentId): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('id', 'actor_type', 'actor_id', 'message', 'creation_timestamp')
            ->from('comments')
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($commentId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('object_type', $qb->createNamedParameter('chat')))
            ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter((string)$roomId)))
            ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment')))
            ->setMaxResults(1);
        return $this->rows($qb)[0] ?? null;
    }

    /** @return list<array<string, mixed>> */
    private function deckItems(string $uid, array $ctx, array $window, array $ignore, array $notifications): array {
        // board id => project id, for this user's contributing projects only.
        $boards = [];
        foreach ($ctx as $id => $p) {
            foreach ($this->projectBoards($p['c']) as $boardId) {
                $boards[$boardId] ??= $id;
            }
        }
        if ($boards === []) {
            return [];
        }
        $items = [];
        $deckBase = $this->route('deck.page.index', '/index.php/apps/deck/');

        // Assignment and mention notifications.
        $cardIds = [];
        foreach ($notifications as $n) {
            if ($n['app'] === 'deck' && $n['object_type'] === 'card' && ctype_digit($n['object_id'])) {
                $cardIds[] = (int)$n['object_id'];
            }
        }
        $cards = $cardIds === [] ? [] : $this->cards(array_values(array_unique($cardIds)), array_keys($boards));
        foreach ($notifications as $n) {
            if ($n['app'] !== 'deck' || $n['object_type'] !== 'card' || !isset($cards[(int)$n['object_id']])) {
                continue;
            }
            $card = $cards[(int)$n['object_id']];
            $actor = DigestPolicy::deckActor($n['subject_parameters']);
            if ($actor === $uid || ($actor !== null && in_array($actor, $ignore, true))) {
                continue;
            }
            $items[] = [
                'key' => ($n['kind'] === DigestPolicy::KIND_CARD_ASSIGNED ? 'card_assigned:' : 'card_mention:') . (int)$n['id'],
                'kind' => $n['kind'],
                'projectId' => $boards[(int)$card['board_id']],
                'personal' => true,
                'ts' => $n['ts'],
                'actor' => $actor !== null && $this->users->userExists($actor) ? $this->person($actor) : null,
                'title' => (string)$card['title'],
                'snippet' => '',
                'url' => $deckBase . '#/board/' . (int)$card['board_id'] . '/card/' . (int)$card['id'],
                'cardId' => (int)$card['id'],
            ];
        }

        // Cards assigned to the user: comments by others, and due dates.
        $assigned = $this->assignedCards($uid, array_keys($boards));
        if ($assigned === []) {
            return $items;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->select('id', 'actor_id', 'message', 'creation_timestamp', 'object_id')
            ->from('comments')
            ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('deckCard')))
            ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment')))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users')))
            ->andWhere($qb->expr()->in('object_id', $qb->createNamedParameter(array_map('strval', array_keys($assigned)), IQueryBuilder::PARAM_STR_ARRAY)))
            ->andWhere($qb->expr()->gte('creation_timestamp', $qb->createNamedParameter($this->dt($window['from']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
            ->andWhere($qb->expr()->lt('creation_timestamp', $qb->createNamedParameter($this->dt($window['to']), IQueryBuilder::PARAM_DATETIME_MUTABLE)))
            ->setMaxResults(500);
        foreach ($this->rows($qb) as $cm) {
            $actor = (string)$cm['actor_id'];
            $card = $assigned[(int)$cm['object_id']] ?? null;
            $ts = $this->ts($cm['creation_timestamp']);
            if ($card === null || $ts === null || $actor === $uid || in_array($actor, $ignore, true)) {
                continue;
            }
            $items[] = [
                'key' => 'card_comment:' . (int)$cm['id'],
                'kind' => DigestPolicy::KIND_CARD_COMMENT,
                'projectId' => $boards[(int)$card['board_id']],
                'personal' => true,
                'ts' => $ts,
                'actor' => $this->person($actor),
                'title' => (string)$card['title'],
                'snippet' => DigestPolicy::snippet((string)$cm['message']),
                'url' => $deckBase . '#/board/' . (int)$card['board_id'] . '/card/' . (int)$card['id'],
                'cardId' => (int)$card['id'],
            ];
        }
        // Overdue (due inside the window) or due within a day of the send.
        foreach ($assigned as $card) {
            if (!empty($card['is_done_column'])) {
                continue;
            }
            $due = $this->ts($card['duedate'] ?? null);
            if ($due === null || $due < $window['from'] || $due >= $window['to'] + 86400) {
                continue;
            }
            $items[] = [
                'key' => 'card_due:' . (int)$card['id'] . ':' . $due,
                'kind' => DigestPolicy::KIND_CARD_DUE,
                'projectId' => $boards[(int)$card['board_id']],
                'personal' => true,
                'ts' => $due,
                'actor' => null,
                'title' => (string)$card['title'],
                'state' => $due < $window['to'] ? 'overdue' : 'due_soon',
                'due' => $due,
                'snippet' => '',
                'url' => $deckBase . '#/board/' . (int)$card['board_id'] . '/card/' . (int)$card['id'],
                'cardId' => (int)$card['id'],
            ];
        }
        return $items;
    }

    /** @return list<int> the project's resolved board plus live boards shared with its groups */
    private function projectBoards(array $c): array {
        $ids = [];
        $main = $this->resolver->deckBoardId($c);
        if ($main !== null) {
            $ids[] = $main;
        }
        $groups = $this->resolver->groupsFor((int)$c['id']);
        if ($groups !== []) {
            $qb = $this->db->getQueryBuilder();
            $qb->selectDistinct('b.id')
                ->from('deck_boards', 'b')
                ->innerJoin('b', 'deck_board_acl', 'a', $qb->expr()->eq('a.board_id', 'b.id'))
                ->where($qb->expr()->eq('b.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
                ->andWhere($qb->expr()->eq('b.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->eq('a.type', $qb->createNamedParameter(1, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->in('a.participant', $qb->createNamedParameter($groups, IQueryBuilder::PARAM_STR_ARRAY)));
            foreach ($this->rows($qb) as $row) {
                $ids[] = (int)$row['id'];
            }
        }
        return array_values(array_unique($ids));
    }

    /**
     * Live cards among $ids on $boardIds.
     *
     * @return array<int, array<string, mixed>>
     */
    private function cards(array $ids, array $boardIds): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('c.id', 'c.title', 'c.duedate', 's.board_id', 's.is_done_column')
            ->from('deck_cards', 'c')
            ->innerJoin('c', 'deck_stacks', 's', $qb->expr()->eq('s.id', 'c.stack_id'))
            ->where($qb->expr()->in('c.id', $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->in('s.board_id', $qb->createNamedParameter($boardIds, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('c.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
        $out = [];
        foreach ($this->rows($qb) as $row) {
            $out[(int)$row['id']] = $row;
        }
        return $out;
    }

    /** @return array<int, array<string, mixed>> live cards on $boardIds assigned to $uid directly */
    private function assignedCards(string $uid, array $boardIds): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('c.id', 'c.title', 'c.duedate', 's.board_id', 's.is_done_column')
            ->from('deck_assigned_users', 'a')
            ->innerJoin('a', 'deck_cards', 'c', $qb->expr()->eq('c.id', 'a.card_id'))
            ->innerJoin('c', 'deck_stacks', 's', $qb->expr()->eq('s.id', 'c.stack_id'))
            ->where($qb->expr()->eq('a.participant', $qb->createNamedParameter($uid)))
            ->andWhere($qb->expr()->eq('a.type', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->in('s.board_id', $qb->createNamedParameter($boardIds, IQueryBuilder::PARAM_INT_ARRAY)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('c.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->setMaxResults(500);
        $out = [];
        foreach ($this->rows($qb) as $row) {
            $out[(int)$row['id']] = $row;
        }
        return $out;
    }

    /** @return list<array<string, mixed>> */
    private function calendarItems(string $uid, string $email, array $ctx, array $window, array $ignore): array {
        $items = [];
        $calendarUrl = $this->route('calendar.view.index', '/index.php/apps/calendar/');
        foreach ($ctx as $id => $p) {
            $uri = $this->resolver->calendarUri($p['c']);
            $calId = $uri !== null ? $this->resolver->calendarIdForUri($uri, $id) : null;
            if ($calId === null) {
                continue;
            }
            // The dav activity backend writes one row per affected user, so a
            // row for this uid means dav itself let them see the calendar.
            $qb = $this->db->getQueryBuilder();
            $qb->select('activity_id', 'timestamp', 'user', 'subject', 'subjectparams')
                ->from('activity')
                ->where($qb->expr()->eq('affecteduser', $qb->createNamedParameter($uid)))
                ->andWhere($qb->expr()->eq('app', $qb->createNamedParameter('dav')))
                ->andWhere($qb->expr()->eq('type', $qb->createNamedParameter('calendar_event')))
                ->andWhere($qb->expr()->eq('object_type', $qb->createNamedParameter('calendar')))
                ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter($calId, IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->gte('timestamp', $qb->createNamedParameter($window['from'], IQueryBuilder::PARAM_INT)))
                ->andWhere($qb->expr()->lt('timestamp', $qb->createNamedParameter($window['to'], IQueryBuilder::PARAM_INT)))
                ->orderBy('activity_id', 'DESC')
                ->setMaxResults(200);
            $seen = [];
            foreach ($this->rows($qb) as $row) {
                $change = DigestPolicy::calendarChange((string)$row['subject']);
                $params = DigestPolicy::calendarParams((string)$row['subjectparams']);
                $actor = (string)($row['user'] ?? '') !== '' ? (string)$row['user'] : (string)$params['actor'];
                if ($change === null || $actor === '' || $actor === $uid || in_array($actor, $ignore, true)) {
                    continue;
                }
                $eventUid = $params['eventUid'];
                if ($eventUid !== null) {
                    if (isset($seen[$eventUid])) {
                        continue; // newest change per event only
                    }
                    $seen[$eventUid] = true;
                }
                $start = null;
                $allDay = false;
                if ($eventUid !== null && $change !== 'deleted') {
                    $ics = $this->calendarObject($calId, $eventUid);
                    if ($ics !== null) {
                        $parsed = DigestPolicy::parseIcs($ics);
                        // Attendees already got an iMIP invitation (spec §2.1).
                        if (DigestPolicy::isAttendee($parsed['attendees'], $email)) {
                            continue;
                        }
                        $start = $parsed['start'];
                        $allDay = $parsed['allDay'];
                    }
                }
                $items[] = [
                    'key' => 'calendar:' . (int)$row['activity_id'],
                    'kind' => DigestPolicy::KIND_CALENDAR,
                    'projectId' => $id,
                    'personal' => false,
                    'ts' => (int)$row['timestamp'],
                    'actor' => $this->person($actor),
                    'title' => $params['classified'] || $params['name'] === null ? 'Private event' : $params['name'],
                    'change' => $change,
                    'start' => $start,
                    'allDay' => $allDay,
                    'snippet' => '',
                    'url' => $calendarUrl,
                ];
            }
        }
        return $items;
    }

    private function calendarObject(int $calId, string $eventUid): ?string {
        $qb = $this->db->getQueryBuilder();
        $qb->select('calendardata')
            ->from('calendarobjects')
            ->where($qb->expr()->eq('calendarid', $qb->createNamedParameter($calId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('uid', $qb->createNamedParameter($eventUid)))
            ->andWhere($qb->expr()->eq('calendartype', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->setMaxResults(1);
        $data = $this->rows($qb)[0]['calendardata'] ?? null;
        if (is_resource($data)) {
            $data = stream_get_contents($data);
        }
        return is_string($data) ? $data : null;
    }

    // ---------------------------------------------------------------- shared

    /**
     * The user's own allowlisted notifications in the window, above both
     * cursors. $maxId is raised to the highest id scanned.
     *
     * @return list<array{id:int, app:string, kind:string, ts:int, object_type:string, object_id:string, subject_parameters:array, message_parameters:string}>
     */
    private function notifications(string $uid, array $window, int $lastSendId, int $after, int &$maxId): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('notification_id', 'app', 'subject', 'subject_parameters', 'message_parameters', 'object_type', 'object_id', 'timestamp')
            ->from('notifications')
            ->where($qb->expr()->eq('user', $qb->createNamedParameter($uid)))
            ->andWhere($qb->expr()->in('app', $qb->createNamedParameter(['spreed', 'deck'], IQueryBuilder::PARAM_STR_ARRAY)))
            ->andWhere($qb->expr()->gt('notification_id', $qb->createNamedParameter(max($lastSendId, $after), IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->gte('timestamp', $qb->createNamedParameter($window['from'], IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->lt('timestamp', $qb->createNamedParameter($window['to'], IQueryBuilder::PARAM_INT)))
            ->orderBy('notification_id', 'ASC')
            ->setMaxResults(1000);
        $out = [];
        foreach ($this->rows($qb) as $row) {
            $id = (int)$row['notification_id'];
            $maxId = max($maxId, $id);
            $kind = DigestPolicy::notificationKind((string)$row['app'], (string)$row['subject']);
            if ($kind === null || !DigestPolicy::notificationFresh($id, $lastSendId, $after)) {
                continue;
            }
            $params = json_decode((string)($row['subject_parameters'] ?? ''), true);
            $out[] = [
                'id' => $id,
                'app' => (string)$row['app'],
                'kind' => $kind,
                'ts' => (int)$row['timestamp'],
                'object_type' => (string)$row['object_type'],
                'object_id' => (string)$row['object_id'],
                'subject_parameters' => is_array($params) ? array_values($params) : [],
                'message_parameters' => (string)($row['message_parameters'] ?? ''),
            ];
        }
        return $out;
    }

    /** oc_notifications_settings.last_send_id: what Nextcloud's own mailer already sent. 0 when there is no row. */
    private function nativeLastSendId(string $uid): int {
        try {
            $qb = $this->db->getQueryBuilder();
            $qb->select('last_send_id')->from('notifications_settings')
                ->where($qb->expr()->eq('user_id', $qb->createNamedParameter($uid)))
                ->setMaxResults(1);
            return (int)($this->rows($qb)[0]['last_send_id'] ?? 0);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: digest: notifications_settings unreadable: ' . $e->getMessage());
            return 0;
        }
    }

    /**
     * The membership gate: the user's own Collectives list, archived projects
     * removed (for admins too, spec §4).
     *
     * @return list<array{id:int, name:string, slug:string, emoji:string}>
     */
    private function memberProjects(string $uid): array {
        $archived = HomeController::parseIdList($this->config->getAppValue(self::APP, 'archived_projects', ''));
        return array_values(array_filter(
            $this->collectives->listForUser($uid),
            static fn(array $c): bool => !in_array((int)$c['id'], $archived, true),
        ));
    }

    /** @return list<string> users directly in, or in a group attached to, any collective's circle */
    private function candidateUids(): array {
        $qb = $this->db->getQueryBuilder();
        $qb->selectDistinct(['m.user_id', 'm.user_type'])
            ->from('collectives', 'c')
            ->innerJoin('c', 'circles_member', 'm', $qb->expr()->eq('m.circle_id', 'c.circle_unique_id'))
            ->where($qb->expr()->in('m.user_type', $qb->createNamedParameter([1, 2], IQueryBuilder::PARAM_INT_ARRAY)));
        $uids = [];
        foreach ($this->rows($qb) as $row) {
            $id = (string)$row['user_id'];
            if ($id === '') {
                continue;
            }
            if ((int)$row['user_type'] === 1) {
                $uids[$id] = true;
                continue;
            }
            foreach ($this->groups->get($id)?->getUsers() ?? [] as $user) {
                if ($user instanceof IUser) {
                    $uids[$user->getUID()] = true;
                }
            }
        }
        return array_map('strval', array_keys($uids));
    }

    /** @return list<string> */
    private function publicRoomTokens(): array {
        $out = [];
        foreach ($this->config->getAppKeys(self::APP) as $key) {
            if (str_starts_with($key, 'public_room.')) {
                $t = $this->config->getAppValue(self::APP, $key, '');
                if ($t !== '') {
                    $out[] = $t;
                }
            }
        }
        return $out;
    }

    private function fail(string $source, \Throwable $e): string {
        $this->logger->warning('projecthub: digest source ' . $source . ' failed: ' . $e->getMessage(), ['exception' => $e]);
        return $source;
    }

    /** @return array{uid:string, displayName:string} */
    private function person(string $uid): array {
        return ['uid' => $uid, 'displayName' => $this->displayName($uid)];
    }

    private function displayName(string $uid): string {
        return $this->names[$uid] ??= ($this->users->get($uid)?->getDisplayName() ?? $uid);
    }

    private function projectUrl(int $id): string {
        return $this->links->projectUrl($id);
    }

    private function postUrl(int $projectId, int $postId): string {
        return $this->links->postUrl($projectId, $postId);
    }

    private function chatUrl(string $token): string {
        return $this->links->chatUrl($token);
    }

    private function route(string $name, string $fallbackPath): string {
        return $this->links->route($name, $fallbackPath);
    }

    private function dt(int $ts): \DateTime {
        return new \DateTime('@' . $ts);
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

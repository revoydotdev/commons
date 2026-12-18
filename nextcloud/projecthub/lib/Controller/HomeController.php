<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\ActivityService;
use OCA\ProjectHub\Service\CategoryService;
use OCA\ProjectHub\Service\EmailPreferencePolicy;
use OCA\ProjectHub\Service\EmailPreferenceService;
use OCA\ProjectHub\Service\GlobalAdmins;
use OCA\ProjectHub\Service\GroupAdminService;
use OCA\ProjectHub\Service\GroupAdminPolicy;
use OCA\ProjectHub\Service\MembersService;
use OCA\ProjectHub\Service\WorkingGroupRolePolicy;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCA\ProjectHub\Service\ResourceResolver;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IGroupManager;
use OCP\IRequest;
use OCP\IUserManager;
use OCP\IURLGenerator;
use OCP\Util;

class HomeController extends Controller {

    public function __construct(
        string $appName,
        IRequest $request,
        private IInitialState $initialState,
        private IConfig $config,
        private ActivityService $activityService,
        private IURLGenerator $urlGenerator,
        private IDBConnection $db,
        private ProjectAccessService $access,
        private ResourceResolver $resolver,
        private IGroupManager $groupManager,
        private CategoryService $categories,
        private GroupAdminService $groupAdmin,
        private EmailPreferenceService $email,
        private MembersService $members,
        private IUserManager $users,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    /** User config key set once someone has seen or dismissed the notification-settings prompt. */
    public const NOTIFY_INTRO_KEY = 'notify_intro_seen';
    /**
     * The same for the email prompt ("one daily summary"), so everyone sees it once, including
     * those who dismissed v1. Shown only once app config email_mode is 'on'.
     */
    public const NOTIFY_INTRO_V2_KEY = 'notify_intro_v2_seen';

    /** Copy for each prompt version (spec §2.7). The template renders these. */
    public const NOTIFY_INTRO_COPY = [
        1 => [
            'title' => 'Choose how your groups notify you',
            'body' => 'Every group sends you all of its activity until you change it. For each group you can keep all activity, get only mentions and direct replies, or turn notifications off.',
            'primary' => 'Set notifications',
            'dismiss' => 'Not now',
        ],
        2 => [
            'title' => 'New: one daily summary instead of separate emails',
            'body' => "Groups you're active in still email you each Message Board post.",
            'primary' => 'Review notification settings',
            'dismiss' => 'Got it',
        ],
    ];

    /** Which prompt to show, 0 for none (EmailPreferencePolicy::introVersion). */
    private function introVersion(bool $hasGroups): int {
        if ($this->userId === null) {
            return 0;
        }
        return EmailPreferencePolicy::introVersion(
            $hasGroups,
            $this->email->mode(),
            $this->config->getUserValue($this->userId, 'projecthub', self::NOTIFY_INTRO_KEY, '0'),
            $this->config->getUserValue($this->userId, 'projecthub', self::NOTIFY_INTRO_V2_KEY, '0'),
        );
    }

    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function index(): TemplateResponse {
        Util::addStyle('projecthub', 'projecthub');
        // The landing's own layout; Collectives loads projecthub.css without it (LoadAssetsListener).
        Util::addStyle('projecthub', 'projecthub-landing');
        Util::addScript('projecthub', 'projecthub-widgets');

        $cards = [];
        if ($this->userId !== null) {
            $cards = $this->buildCards($this->userId);
        }

        $this->initialState->provideInitialState('projects', $cards);
        $introVersion = $this->introVersion($cards !== []);

        return new TemplateResponse('projecthub', 'main', [
            'cards' => $cards,
            'categories' => $this->categories->all(),
            'optionsUrl' => $this->urlGenerator->linkToRoute('projecthub.options.index'),
            'notificationsUrl' => $this->urlGenerator->linkToRoute('projecthub.options.section', ['section' => 'notifications']),
            // Manage groups is its own button, for global admins only.
            'manageUrl' => $this->groupAdmin->isAdmin($this->userId)
                ? $this->urlGenerator->linkToRoute('projecthub.options.section', ['section' => 'manage'])
                : '',
            // First visit: point people at their notification settings until they open them or dismiss it.
            'showNotifyIntro' => $introVersion !== 0,
            'notifyIntro' => self::NOTIFY_INTRO_COPY[$introVersion] ?? null,
            // Not 'logoUrl': TemplateResponse params reach the page layout too, and
            // layout.user.php uses $_['logoUrl'] as the header logo's link target.
            'welcomeLogoSrc' => $this->headerLogoUrl(),
            'liveEvent' => $this->userId === null ? null : $this->liveEvent($this->userId),
        ]);
    }

    /**
     * The "Join the live event" button. App config `live_event` is JSON
     * {"token":"<talk token>","label":"<optional text>","until":"<optional ISO time>"}; delete the
     * key (or let `until` pass) to remove the button. Shown to global admins and to the room's
     * owners/moderators only, and for them it takes the featured row's place.
     *
     * @return array{url:string, label:string, name:string}|null
     */
    private function liveEvent(string $userId): ?array {
        $cfg = self::parseLiveEvent(
            $this->config->getAppValue('projecthub', 'live_event', ''),
            time(),
        );
        if ($cfg === null) {
            return null;
        }
        try {
            $qb = $this->db->getQueryBuilder();
            $qb->select('r.name')
                ->from('talk_rooms', 'r')
                ->where($qb->expr()->eq('r.token', $qb->createNamedParameter($cfg['token'])))
                ->setMaxResults(1);
            $res = $qb->executeQuery();
            $name = $res->fetchOne();
            $res->closeCursor();
            if ($name === false) {
                return null;
            }
            if (!$this->groupAdmin->isAdmin($userId)) {
                $qb = $this->db->getQueryBuilder();
                $qb->select('a.id')
                    ->from('talk_attendees', 'a')
                    ->innerJoin('a', 'talk_rooms', 'r', $qb->expr()->eq('r.id', 'a.room_id'))
                    ->where($qb->expr()->eq('r.token', $qb->createNamedParameter($cfg['token'])))
                    ->andWhere($qb->expr()->eq('a.actor_type', $qb->createNamedParameter('users')))
                    ->andWhere($qb->expr()->eq('a.actor_id', $qb->createNamedParameter($userId)))
                    // Talk participant types: 1 owner, 2 moderator.
                    ->andWhere($qb->expr()->in('a.participant_type', $qb->createNamedParameter([1, 2], IQueryBuilder::PARAM_INT_ARRAY)))
                    ->setMaxResults(1);
                $res = $qb->executeQuery();
                $isModerator = $res->fetchOne() !== false;
                $res->closeCursor();
                if (!$isModerator) {
                    return null;
                }
            }
        } catch (\Throwable $e) {
            \OC::$server->get(\Psr\Log\LoggerInterface::class)
                ->warning('projecthub: live_event lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return null;
        }
        return [
            'url' => $this->urlGenerator->linkToRoute('spreed.Page.showCall', ['token' => $cfg['token']]),
            'label' => $cfg['label'] !== '' ? $cfg['label'] : 'Join the live event',
            'name' => (string)$name,
        ];
    }

    /**
     * Pure parse of app config `live_event`. Null when unset, malformed, or past `until`.
     *
     * @return array{token:string, label:string}|null
     */
    public static function parseLiveEvent(string $raw, int $now): ?array {
        if (trim($raw) === '') {
            return null;
        }
        $data = json_decode($raw, true);
        if (!is_array($data) || !is_string($data['token'] ?? null) || !preg_match('/^[a-z0-9]{4,32}$/', $data['token'])) {
            return null;
        }
        if (isset($data['until'])) {
            $until = is_string($data['until']) ? strtotime($data['until']) : false;
            if ($until === false || $now >= $until) {
                return null;
            }
        }
        $label = is_string($data['label'] ?? null) ? trim($data['label']) : '';
        return ['token' => $data['token'], 'label' => mb_substr($label, 0, 120)];
    }

    /** The first-visit prompt's "Not now". */
    #[NoAdminRequired]
    public function dismissNotifyIntro(): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        $this->config->setUserValue($this->userId, 'projecthub', self::NOTIFY_INTRO_KEY, '1');
        if (EmailPreferencePolicy::introV2Enabled($this->email->mode())) {
            $this->config->setUserValue($this->userId, 'projecthub', self::NOTIFY_INTRO_V2_KEY, '1');
        }
        return new DataResponse(['ok' => true]);
    }

    #[NoAdminRequired]
    public function markVisit(int $id): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $this->access->requireMember($this->userId, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        $this->config->setUserValue(
            $this->userId,
            'projecthub',
            'lastVisit.' . $id,
            (string)time(),
        );
        return new DataResponse(['ok' => true]);
    }

    #[NoAdminRequired]
    public function setPin(int $id, bool $pinned): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $this->access->requireMember($this->userId, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }

        $this->config->setUserValue(
            $this->userId,
            'projecthub',
            'pinned.' . $id,
            $pinned ? '1' : '0',
        );
        return new DataResponse(['ok' => true, 'pinned' => $pinned]);
    }

    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function activity(int $id, int $limit = 6): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }

        try {
            $collectiveService = \OC::$server->get(\OCA\Collectives\Service\CollectiveService::class);
            $collective = null;
            foreach ($collectiveService->getCollectives($this->userId) as $c) {
                if ((int)$c->getId() === $id) {
                    $collective = $c;
                    break;
                }
            }
            if ($collective === null) {
                return new DataResponse([], Http::STATUS_NOT_FOUND);
            }

            $safeLimit = max(1, min(20, $limit));
            $feed = $this->activityService->getRecentFeed([$collective], $this->userId, $safeLimit);

            return new DataResponse([
                'collectiveId' => $id,
                'name' => $collective->getName(),
                'activities' => $feed[$id] ?? [],
            ]);
        } catch (\Throwable $e) {
            \OC::$server->get(\Psr\Log\LoggerInterface::class)
                ->warning('projecthub: activity lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse([], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    /**
     * Per-collective tool links for the Basecamp-style card grid injected on
     * collective landing pages. Resources are resolved by the naming
     * conventions commons-project-create.sh establishes: Deck board titled like
     * the collective (preferring the group-ACL'd board over Basecamp-import
     * duplicates), Talk room "{name} – Chat", groupfolder mounted at the
     * collective name. Membership is enforced by resolving the collective
     * through the caller's own collectives list.
     */
    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function links(int $id): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }

        $name = null;
        $collective = null;
        try {
            $collectiveService = \OC::$server->get(\OCA\Collectives\Service\CollectiveService::class);
            foreach ($collectiveService->getCollectives($this->userId) as $c) {
                if ((int)$c->getId() === $id) {
                    $name = $c->getName();
                    $collective = $c;
                    break;
                }
            }
        } catch (\Throwable $e) {
            \OC::$server->get(\Psr\Log\LoggerInterface::class)
                ->warning('projecthub: links lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse([], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
        if ($name === null) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }

        $links = [
            'docs' => $this->route('files.view.index', '/index.php/apps/files/')
                . '?dir=' . rawurlencode($this->filesDir($name)),
            'talk' => null,
            'tasks' => null,
            'forms' => $this->route('forms.page.index', '/index.php/apps/forms/'),
            'calendar' => $this->route('calendar.view.index', '/index.php/apps/calendar/'),
        ];

        $resolved = $this->resolver->resolve(['id' => $id, 'name' => $name]);
        if (($token = $resolved['talkToken']) !== null) {
            $links['talk'] = $this->route(
                'spreed.Page.showCall',
                '/index.php/call/' . $token,
                ['token' => $token],
            );
        }
        if (($boardId = $resolved['deckBoardId']) !== null) {
            $links['tasks'] = $this->route('deck.page.index', '/index.php/apps/deck/') . '#/board/' . $boardId;
        }

        return new DataResponse(['name' => $name, 'links' => $links]);
    }

    /** linkToRoute with a webroot-prefixed fallback when the route is unknown. */
    private function route(string $name, string $fallbackPath, array $params = []): string {
        try {
            return $this->urlGenerator->linkToRoute($name, $params);
        } catch (\Throwable) {
            return \OC::$WEBROOT . $fallbackPath;
        }
    }

    /** Groupfolder mount named after the collective, else its Collectives folder. */
    private function filesDir(string $name): string {
        $qb = $this->db->getQueryBuilder();
        $qb->select('folder_id')
            ->from('group_folders')
            ->where($qb->expr()->eq('mount_point', $qb->createNamedParameter($name, IQueryBuilder::PARAM_STR)))
            ->setMaxResults(1);
        $r = $qb->executeQuery();
        $row = $r->fetch();
        $r->closeCursor();
        return $row !== false ? '/' . $name : '/.Collectives/' . $name;
    }

    /**
     * @return list<array{id:int, name:string, slug:string, emoji:string, url:string,
     *   description:string, pinned:bool, lastVisit:int, type:string, color:int}>
     */
    private function buildCards(string $userId): array {
        try {
            $collectiveService = \OC::$server->get(\OCA\Collectives\Service\CollectiveService::class);
            $collectives = $collectiveService->getCollectives($userId);
        } catch (\Throwable $e) {
            \OC::$server->get(\Psr\Log\LoggerInterface::class)
                ->warning('projecthub: failed to load collectives: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }

        if (empty($collectives)) {
            return [];
        }

        // Archived projects (app config `archived_projects`, comma-separated
        // collective ids) are shown to instance admins only, in a collapsed
        // section at the bottom of the list; everyone else never sees them.
        $archivedIds = self::parseIdList($this->config->getAppValue('projecthub', 'archived_projects', ''));
        // Private groups (app config `private_projects`, comma-separated collective ids) carry a red
        // "Private" label under their name, so their names need not say so.
        $privateIds = self::parseIdList($this->config->getAppValue('projecthub', 'private_projects', ''));
        // Lead projects (app config `lead_projects`, comma-separated collective ids, in order) come
        // first within their category for everyone, ahead of the per-user pinned/recent order.
        $leadIds = self::parseIdList($this->config->getAppValue('projecthub', 'lead_projects', ''));
        // Featured projects (app config `featured_projects`, comma-separated collective ids, in order) are
        // lifted out of their category into a centred row at the top of the home page, for everyone.
        $featuredIds = self::parseIdList($this->config->getAppValue('projecthub', 'featured_projects', ''));
        $isAdmin = $this->groupManager->isAdmin($userId);
        // One group lookup for the viewer; every card's role badge is derived from it.
        $viewer = $this->users->get($userId);
        $viewerGroups = $viewer === null ? [] : array_values($this->groupManager->getUserGroupIds($viewer));

        // One query for every card's project groups (role badge below).
        $groupsById = $this->members->groupsForMany(array_map(static fn($c): int => (int)$c->getId(), array_values((array)$collectives)));

        // Stored per-card keys, listed once; absent keys take the same defaults as a read would.
        $appKeys = array_flip($this->config->getAppKeys('projecthub'));
        $userKeys = array_flip($this->config->getUserKeys($userId, 'projecthub'));
        $categoryKeys = $this->categories->keys();
        $categoryOverrides = $this->categories->overridesFor();

        $cards = [];
        foreach ($collectives as $c) {
            $archived = in_array((int)$c->getId(), $archivedIds, true);
            if ($archived && !$isAdmin) {
                continue;
            }
            $id = $c->getId();
            $slug = $c->getSlug() ?: '';
            $urlPart = $slug !== '' ? $slug . '-' . $id : $c->getName();

            $cards[] = [
                'id' => $id,
                'name' => $c->getName(),
                'slug' => $slug,
                'emoji' => $c->getEmoji() ?? '',
                'url' => $this->urlGenerator->linkToRoute('collectives.start.indexPath', ['path' => $urlPart]),
                'description' => isset($appKeys['description.' . $id])
                    ? $this->config->getAppValue('projecthub', 'description.' . $id, '')
                    : '',
                'pinned' => isset($userKeys['pinned.' . $id])
                    && $this->config->getUserValue($userId, 'projecthub', 'pinned.' . $id, '0') === '1',
                'lastVisit' => isset($userKeys['lastVisit.' . $id])
                    ? (int)$this->config->getUserValue($userId, 'projecthub', 'lastVisit.' . $id, '0')
                    : 0,
                'private' => in_array($id, $privateIds, true),
                'role' => self::roleFor($viewerGroups, MembersService::pickGroup($groupsById[(int)$id] ?? [])),
                'lead' => ($r = array_search((int)$id, $leadIds, true)) === false ? PHP_INT_MAX : $r,
                'color' => ($id % 8) + 1,
                'archived' => $archived,
                'featured' => ($f = array_search((int)$id, $featuredIds, true)) === false ? null : $f,
                'category' => $this->categories->categoryFor(
                    $c->getName(),
                    $categoryOverrides[(int)$id] ?? '',
                    $categoryKeys,
                ),
            ];
        }

        usort($cards, static function(array $a, array $b): int {
            if ($a['lead'] !== $b['lead']) {
                return $a['lead'] <=> $b['lead'];
            }
            if ($a['pinned'] !== $b['pinned']) {
                return $a['pinned'] ? -1 : 1;
            }
            if ($a['lastVisit'] !== $b['lastVisit']) {
                return $b['lastVisit'] <=> $a['lastVisit'];
            }
            return strcasecmp($a['name'], $b['name']);
        });

        return $cards;
    }

    /**
     * The viewer's badge on a group card: 'chair', 'active' or null. Global admins are active in
     * every group (owner, 2026-12-08) unless they chair it; observers get null. Pure; the caller
     * fetches $viewerGroups once per request.
     *
     * @param list<string> $viewerGroups every group id of the viewer
     */
    public static function roleFor(array $viewerGroups, ?string $projGroup): ?string {
        if (WorkingGroupRolePolicy::isEffectiveChair($viewerGroups, $projGroup)) {
            return 'chair';
        }
        $active = WorkingGroupRolePolicy::activeGroup($projGroup);
        if ($active !== null && GlobalAdmins::isMember($viewerGroups)) {
            return 'active';
        }
        return $active !== null && in_array($active, $viewerGroups, true) ? 'active' : null;
    }

    /** Themed header logo (the one top left), cache-busted like core does. */
    private function headerLogoUrl(): string {
        try {
            $url = $this->urlGenerator->linkToRoute('theming.Theming.getImage', ['key' => 'logoheader']);
            return $url . '?v=' . rawurlencode($this->config->getAppValue('theming', 'cachebuster', '0'));
        } catch (\Throwable) {
            return '';
        }
    }

    /** Default category keys ([]); the live list is CategoryService (app config `categories`). */
    public const CATEGORIES = [];

    /**
     * Home-page section for a project. An explicit app config value
     * `category.<collectiveId>` (any configured key, default CATEGORIES) wins;
     * otherwise the name decides: "... Hub" -> hubs, "... Working Group" ->
     * working-groups, else other.
     *
     * @param list<string>|null $keys configured category keys
     */
    public static function categoryFor(string $name, string $override, ?array $keys = null): string {
        return GroupAdminPolicy::categoryFor($name, $override, $keys ?? self::CATEGORIES);
    }

    /** @return list<int> */
    public static function parseIdList(string $raw): array {
        $ids = [];
        foreach (explode(',', $raw) as $part) {
            $part = trim($part);
            if ($part !== '' && ctype_digit($part)) {
                $ids[] = (int)$part;
            }
        }
        return array_values(array_unique($ids));
    }
}

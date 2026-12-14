<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\CollectivesAdapter;
use OCA\ProjectHub\Service\MembersException;
use OCA\ProjectHub\Service\MembersService;
use OCA\ProjectHub\Service\ActiveContactsService;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCA\ProjectHub\Service\ProjectDataService;
use OCA\ProjectHub\Service\WorkingGroupRolePolicy;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\IConfig;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Util;
use Psr\Log\LoggerInterface;

/**
 * Project page: one collective as a dashboard. Every action resolves the
 * collective through ProjectAccessService::requireMember() before reading any
 * project data; non-members and unknown ids both get 404.
 */
class ProjectController extends Controller {

    /** Widget whitelist for data(); anything else is a 404. */
    private const WIDGETS = ['docs', 'todos', 'schedule', 'chat', 'activity', 'assignments', 'files', 'calendar'];

    /** Names widgets() accepts: the per-widget set plus the Message Board and hill chart. */
    private const BATCH = [...self::WIDGETS, 'board', 'hill'];

    public function __construct(
        string $appName,
        IRequest $request,
        private IInitialState $initialState,
        private IConfig $config,
        private IURLGenerator $urlGenerator,
        private IUserManager $userManager,
        private ProjectAccessService $access,
        private CollectivesAdapter $collectives,
        private ProjectDataService $dataService,
        private HomeController $home,
        private MembersService $membersService,
        private ActiveContactsService $activeContacts,
        private LoggerInterface $logger,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function show(int $id): TemplateResponse|DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }

        Util::addScript('projecthub', 'projecthub-home');
        // M2 (Lane B): load the Files Viewer (and richdocuments' handler) so the explorer can
        // open Office files, images and PDFs in-page with OCA.Viewer.open.
        $viewerEvent = 'OCA\\Viewer\\Event\\LoadViewer';
        if (class_exists($viewerEvent)) {
            \OCP\Server::get(\OCP\EventDispatcher\IEventDispatcher::class)->dispatchTyped(new $viewerEvent());
        }
        Util::addStyle('projecthub', 'projecthub-home');

        $members = $this->collectives->members($uid, $id, CollectivesAdapter::MEMBER_CAP);
        $description = $this->config->getAppValue('projecthub', 'description.' . $id, '');
        $pinned = $this->config->getUserValue($uid, 'projecthub', 'pinned.' . $id, '0') === '1';
        $this->config->setUserValue($uid, 'projecthub', 'lastVisit.' . $id, (string)time());

        $linkData = $this->home->links($id)->getData();
        $raw = is_array($linkData['links'] ?? null) ? $linkData['links'] : [];
        $links = [
            'docs' => $raw['docs'] ?? null,
            'wiki' => $raw['wiki'] ?? null,
            'talk' => $raw['talk'] ?? null,
            'tasks' => $raw['tasks'] ?? null,
            'calendar' => $raw['calendar'] ?? null,
        ];

        $user = $this->userManager->get($uid);
        $group = $this->membersService->groupFor((int)$collective['id']);
        $tier = $this->membersService->tierFor($uid, $group);
        $isAdmin = $this->membersService->isAdmin($uid);
        $this->initialState->provideInitialState('project', [
            'id' => (int)$collective['id'],
            'name' => $collective['name'],
            'emoji' => $collective['emoji'],
            'description' => $description,
            'pinned' => $pinned,
            'members' => $members['members'],
            'memberTotal' => $members['total'],
            // Working Group Chairs (chair-<slug>), shown apart from other project members.
            'chairs' => $this->membersService->chairsFor($group),
            // Active members for everyone; the Observers row only for admins and chairs.
            'tiers' => $this->membersService->tierRoster(
                $group,
                // tierFor gives 'admin' only to the local admin group and the global admins
                // (GlobalAdmins), not to site-admins silo admins.
                in_array($tier, [WorkingGroupRolePolicy::TIER_ADMIN, WorkingGroupRolePolicy::TIER_CHAIR], true),
            ),
            // The caller's own tier here: 'admin'|'chair'|'active'|'observer'.
            'myTier' => $tier,
            // Nextcloud admins only; MembersController re-checks server-side.
            'canManageMembers' => $isAdmin && $group !== null,
            // Admins and effective chairs may search and add observers.
            'canAddMembers' => $group !== null && ($isAdmin || $tier === WorkingGroupRolePolicy::TIER_CHAIR),
            'links' => $links,
            'landingUrl' => $this->route('projecthub.home.index', '/index.php/apps/projecthub/'),
            'wikiHomeUrl' => $this->dataService->wikiUrl($collective),
        ]);
        $this->initialState->provideInitialState('user', [
            'uid' => $uid,
            'displayName' => $user !== null ? $user->getDisplayName() : $uid,
        ]);

        // Page/tab title: layout.user.php (core/templates) reads $_['pageTitle']
        // and renders "<pageTitle> - " in <title>. TemplateResponse::setParams()
        // (lib/public/AppFramework/Http/TemplateResponse.php) replaces the param
        // array, so this is the only param set here. project.php is unchanged.
        $response = new TemplateResponse('projecthub', 'project');
        $response->setParams(['pageTitle' => $collective['name']]);
        return $response;
    }

    /** /p/{id}/{tab}: same page as the home; the client router renders the tab. */
    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function showTab(int $id, string $tab): TemplateResponse|DataResponse {
        return $this->show($id);
    }

    /** /p/{id}/{tab}/{rest}: deep link inside a tab (e.g. a folder path). */
    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function showTabPath(int $id, string $tab, string $rest): TemplateResponse|DataResponse {
        return $this->show($id);
    }

    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function data(int $id, string $widget): DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        if (!in_array($widget, self::WIDGETS, true)) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }

        try {
            return new DataResponse($this->dataService->widget($uid, $collective, $widget));
        } catch (\Throwable $e) {
            $this->logger->warning(
                'projecthub: project widget ' . $widget . ' failed: ' . $e->getMessage(),
                ['exception' => $e],
            );
            return new DataResponse(['error' => true], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    /**
     * Several home widgets in one response: GET /api/p/{id}/widgets?w=docs,todos,... Each name
     * comes back as {ok:true, data} or {ok:false, error}, so one failing widget leaves the rest
     * intact. The per-widget data() route keeps working for callers that still use it.
     */
    #[NoAdminRequired]
    public function widgets(int $id, string $w = ''): DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        $names = array_values(array_unique(array_filter(
            array_map('trim', explode(',', $w)),
            static fn(string $n): bool => $n !== '',
        )));
        if ($names === [] || array_diff($names, self::BATCH) !== []) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }

        $widgets = [];
        foreach ($names as $name) {
            try {
                $widgets[$name] = ['ok' => true, 'data' => $this->dataService->widget($uid, $collective, $name)];
            } catch (\Throwable $e) {
                $this->logger->warning(
                    'projecthub: project widget ' . $name . ' failed: ' . $e->getMessage(),
                    ['exception' => $e],
                );
                $widgets[$name] = ['ok' => false, 'error' => 'server_error'];
            }
        }
        return new DataResponse(['widgets' => $widgets]);
    }

    /**
     * "I'd Like to Participate": is the caller's request pending? Only observers can have one,
     * so other tiers are answered without asking the portal.
     */
    #[NoAdminRequired]
    public function participationStatus(int $id): DataResponse {
        $ctx = $this->participationContext($id);
        if ($ctx instanceof DataResponse) {
            return $ctx;
        }
        if ($ctx['tier'] !== WorkingGroupRolePolicy::TIER_OBSERVER) {
            return new DataResponse(['tier' => $ctx['tier'], 'status' => 'none', 'requestedAt' => null]);
        }
        return $this->callParticipation('status', $ctx);
    }

    /** Observer becomes active at once; the portal mails admins and chairs an FYI. Idempotent. */
    #[NoAdminRequired]
    public function participationRequest(int $id): DataResponse {
        $ctx = $this->participationContext($id);
        if ($ctx instanceof DataResponse) {
            return $ctx;
        }
        if ($ctx['tier'] !== WorkingGroupRolePolicy::TIER_OBSERVER) {
            return new DataResponse(['error' => 'Only observing members can ask to participate.'], Http::STATUS_CONFLICT);
        }
        $resp = $this->callParticipation('request', $ctx);
        $data = $resp->getData();
        if ($resp->getStatus() === Http::STATUS_OK && is_array($data) && ($data['changed'] ?? false) === true) {
            // Self-serve: the lldap change is made; show it in Nextcloud now, not at the hourly sync.
            $this->membersService->syncNow();
            $this->syncContacts($ctx['group']);
        }
        return $resp;
    }

    /** Active member steps back to observing at once; admins and chairs get an FYI mail. */
    #[NoAdminRequired]
    public function participationStepBack(int $id): DataResponse {
        $ctx = $this->participationContext($id);
        if ($ctx instanceof DataResponse) {
            return $ctx;
        }
        if ($ctx['tier'] === WorkingGroupRolePolicy::TIER_CHAIR) {
            return new DataResponse(['error' => "Chairs can't step back from here. Ask an admin to change your role."], Http::STATUS_CONFLICT);
        }
        if ($ctx['tier'] !== WorkingGroupRolePolicy::TIER_ACTIVE) {
            return new DataResponse(['error' => 'Only active members can step back.'], Http::STATUS_CONFLICT);
        }
        $resp = $this->callParticipation('step-back', $ctx);
        if ($resp->getStatus() === Http::STATUS_OK) {
            // Best effort: show the lldap change in Nextcloud now, not at the next hourly sync.
            $this->membersService->syncNow();
            $this->syncContacts($ctx['group']);
        }
        return $resp;
    }

    /** @return array{uid:string, group:string, tier:string, name:string}|DataResponse */
    private function participationContext(int $id): array|DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        $group = $this->membersService->groupFor((int)$collective['id']);
        if ($group === null) {
            return new DataResponse(['error' => 'This project has no manageable group.'], Http::STATUS_CONFLICT);
        }
        return [
            'uid' => $uid,
            'group' => $group,
            'tier' => $this->membersService->tierFor($uid, $group),
            'name' => (string)$collective['name'],
        ];
    }

    /** @param array{uid:string, group:string, tier:string, name:string} $ctx */
    private function callParticipation(string $action, array $ctx): DataResponse {
        $user = $this->userManager->get($ctx['uid']);
        try {
            $data = $this->membersService->participation(
                $action,
                $ctx['uid'],
                $ctx['group'],
                $user !== null ? $user->getDisplayName() : $ctx['uid'],
                $ctx['name'],
            );
        } catch (MembersException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_GATEWAY);
        }
        return new DataResponse(['tier' => $ctx['tier']] + $data);
    }

    /** Best effort: refresh the group's "Active members" address book now, not at the hourly job. */
    private function syncContacts(string $group): void {
        try {
            $this->activeContacts->syncGroup($group);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: active-member contacts sync failed for ' . $group . ': ' . $e->getMessage());
        }
    }

    /** linkToRoute with a webroot-prefixed fallback when the route is unknown. */
    private function route(string $name, string $fallbackPath): string {
        try {
            return $this->urlGenerator->linkToRoute($name);
        } catch (\Throwable) {
            return \OC::$WEBROOT . $fallbackPath;
        }
    }
}

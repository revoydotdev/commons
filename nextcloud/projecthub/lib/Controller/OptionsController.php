<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\CategoryService;
use OCA\ProjectHub\Service\EmailPreferencePolicy;
use OCA\ProjectHub\Service\EmailPreferenceService;
use OCA\ProjectHub\Service\GroupAdminService;
use OCA\ProjectHub\Service\GroupOptionsPolicy;
use OCA\ProjectHub\Service\GroupOptionsService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\IConfig;
use OCP\IRequest;
use OCP\Util;

class OptionsController extends Controller {

    public const SECTIONS = ['notifications'];
    /** Global admins only; anyone else gets a 404 for it. */
    public const ADMIN_SECTIONS = ['manage'];

    public function __construct(
        string $appName,
        IRequest $request,
        private IInitialState $initialState,
        private GroupOptionsService $options,
        private GroupAdminService $admin,
        private CategoryService $categories,
        private IConfig $config,
        private EmailPreferenceService $email,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function index(): TemplateResponse {
        return $this->page('notifications');
    }

    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function section(string $section): TemplateResponse|DataResponse {
        // Old bookmarks: the Visibility section no longer exists.
        if ($section === 'visibility') {
            $section = 'notifications';
        }
        $allowed = in_array($section, self::SECTIONS, true)
            || (in_array($section, self::ADMIN_SECTIONS, true) && $this->admin->isAdmin($this->userId));
        if (!$allowed) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        return $this->page($section);
    }

    private function page(string $section): TemplateResponse {
        // Seeing the notification settings once is what the home page's first-visit prompt asks for.
        if ($this->userId !== null && $section === 'notifications') {
            $this->config->setUserValue($this->userId, 'projecthub', HomeController::NOTIFY_INTRO_KEY, '1');
            // v2 ("one daily summary") counts as seen only once it is actually being shown.
            if (EmailPreferencePolicy::introV2Enabled($this->email->mode())) {
                $this->config->setUserValue($this->userId, 'projecthub', HomeController::NOTIFY_INTRO_V2_KEY, '1');
            }
        }
        Util::addStyle('projecthub', 'projecthub');
        Util::addStyle('projecthub', 'projecthub-options');
        Util::addScript('projecthub', 'projecthub-options');

        $groups = $this->userId === null ? [] : $this->options->listGroups($this->userId);
        $this->initialState->provideInitialState('groups', $groups);
        $this->initialState->provideInitialState('section', $section);
        // No 'email' state hides every email control (app config email_mode, spec §6 slice 1
        // rollout); the client's loadState fallback is null. Nextcloud logs a warning for a null
        // initial state, so it is left out rather than provided as null.
        $email = $this->userId === null ? null : $this->options->emailSettings($this->userId);
        if ($email !== null) {
            $this->initialState->provideInitialState('email', $email);
        }
        $isAdmin = $this->admin->isAdmin($this->userId);
        $this->initialState->provideInitialState('isAdmin', $isAdmin);
        $this->initialState->provideInitialState('categories', $this->categories->all());
        $this->initialState->provideInitialState('adminGroups', $isAdmin ? $this->admin->listVisibleGroups((string)$this->userId) : []);

        return new TemplateResponse('projecthub', 'options', ['section' => $section]);
    }

    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function list(): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        return new DataResponse([
            'groups' => $this->options->listGroups($this->userId),
            'email' => $this->options->emailSettings($this->userId),
        ]);
    }

    /** The CSRF check stays on here: the client sends the requesttoken header. */
    #[NoAdminRequired]
    public function update(int $id): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        [$changes, $error] = self::validateGroupChange($this->request->getParams());
        if ($error !== null) {
            return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
        }
        try {
            $group = $this->options->update($this->userId, $id, $changes);
        } catch (\InvalidArgumentException $e) {
            return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
        }
        if ($group === null) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        return new DataResponse($group);
    }

    /**
     * Batch update: one level for every listed group, or for `ids`. Same CSRF and
     * auth as update(); validation is the same policy, applied once.
     *
     * The same PUT also carries the person-wide email settings (global, personalNow,
     * nativeMail: 'off'), sent on their own: this is "my options" as one resource.
     */
    #[NoAdminRequired]
    public function updateAll(): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        $params = $this->request->getParams();
        $settingKeys = array_intersect_key($params, ['global' => 1, 'personalNow' => 1, 'nativeMail' => 1]);
        if ($settingKeys !== [] && !isset($params['notify']) && !isset($params['email'])) {
            [$settings, $error] = EmailPreferencePolicy::validateSettings($settingKeys);
            if ($error !== null) {
                return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
            }
            try {
                return new DataResponse($this->options->updateEmailSettings($this->userId, $settings));
            } catch (\InvalidArgumentException $e) {
                return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
            }
        }
        [$changes, $error] = self::validateGroupChange($params);
        if ($error === null) {
            [$ids, $error] = GroupOptionsPolicy::parseIds($params['ids'] ?? null);
        }
        if ($error !== null) {
            return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
        }
        try {
            return new DataResponse($this->options->updateMany($this->userId, $ids, $changes));
        } catch (\InvalidArgumentException $e) {
            return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
        }
    }

    /**
     * In-app level (notify, GroupOptionsPolicy) and/or email level (email, EmailPreferencePolicy).
     *
     * @return array{0: array{notify?:string, email?:string}, 1: ?string}
     */
    private static function validateGroupChange(array $params): array {
        [$email, $emailError] = EmailPreferencePolicy::validateLevel($params);
        if ($emailError !== null) {
            return [[], $emailError];
        }
        [$changes, $error] = GroupOptionsPolicy::validate(array_intersect_key($params, ['notify' => 1]));
        if ($error === 'nothing_to_update' && $email !== null) {
            [$changes, $error] = [[], null];
        }
        if ($email !== null) {
            $changes['email'] = $email;
        }
        return [$changes, $error];
    }
}

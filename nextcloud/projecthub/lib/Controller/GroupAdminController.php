<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\CategoryService;
use OCA\ProjectHub\Service\GroupAdminException;
use OCA\ProjectHub\Service\GroupAdminPolicy;
use OCA\ProjectHub\Service\GroupAdminService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;

/**
 * Admin JSON API for Manage groups. Open to any logged-in user at the
 * framework level (the global admins are lldap org-admins members, not
 * necessarily Nextcloud admins); every action checks the gate itself and
 * answers 403 otherwise. Writes keep the CSRF check.
 */
class GroupAdminController extends Controller {

    public function __construct(
        string $appName,
        IRequest $request,
        private GroupAdminService $admin,
        private CategoryService $categories,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    private function denied(): ?DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        if (!$this->admin->isAdmin($this->userId)) {
            return new DataResponse(['error' => 'forbidden'], Http::STATUS_FORBIDDEN);
        }
        return null;
    }

    private function fail(GroupAdminException $e): DataResponse {
        return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
    }

    #[NoAdminRequired]
    public function list(): DataResponse {
        if (($d = $this->denied()) !== null) {
            return $d;
        }
        return new DataResponse([
            'categories' => $this->categories->all(),
            'groups' => $this->admin->listVisibleGroups((string)$this->userId),
        ]);
    }

    #[NoAdminRequired]
    public function updateGroup(int $id): DataResponse {
        if (($d = $this->denied()) !== null) {
            return $d;
        }
        $input = array_intersect_key($this->request->getParams(), ['name' => 1, 'category' => 1]);
        [$changes, $error] = GroupAdminPolicy::validateGroupUpdate($input, $this->categories->keys());
        if ($error !== null) {
            return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
        }
        try {
            return new DataResponse($this->admin->updateGroup((string)$this->userId, $id, $changes));
        } catch (GroupAdminException $e) {
            return $this->fail($e);
        }
    }

    #[NoAdminRequired]
    public function createCategory(): DataResponse {
        if (($d = $this->denied()) !== null) {
            return $d;
        }
        [$label, $error] = GroupAdminPolicy::validateName($this->request->getParam('label'));
        if ($error !== null) {
            return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
        }
        try {
            return new DataResponse(['categories' => $this->admin->createCategory($label)]);
        } catch (GroupAdminException $e) {
            return $this->fail($e);
        }
    }

    #[NoAdminRequired]
    public function renameCategory(string $key): DataResponse {
        if (($d = $this->denied()) !== null) {
            return $d;
        }
        [$label, $error] = GroupAdminPolicy::validateName($this->request->getParam('label'));
        if ($error !== null) {
            return new DataResponse(['error' => $error], Http::STATUS_BAD_REQUEST);
        }
        try {
            return new DataResponse(['categories' => $this->admin->renameCategory($key, $label)]);
        } catch (GroupAdminException $e) {
            return $this->fail($e);
        }
    }

    #[NoAdminRequired]
    public function deleteCategory(string $key): DataResponse {
        if (($d = $this->denied()) !== null) {
            return $d;
        }
        try {
            return new DataResponse(['categories' => $this->admin->deleteCategory((string)$this->userId, $key)]);
        } catch (GroupAdminException $e) {
            return $this->fail($e);
        }
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\GroupAdminException;
use OCA\ProjectHub\Service\RecordingSettingsService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;

/** Talk's Recording button (patch 0013). Takes the group chat's Talk token. */
class RecordingController extends Controller {
    public function __construct(
        string $appName,
        IRequest $request,
        private RecordingSettingsService $settings,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function status(string $token = ''): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        return new DataResponse($this->settings->status($this->userId, $token));
    }

    #[NoAdminRequired]
    public function save(string $token = '', bool $record = false, bool $transcribe = false): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            return new DataResponse($this->settings->save($this->userId, $token, $record, $transcribe));
        } catch (GroupAdminException $e) {
            return new DataResponse(
                ['error' => $e->getMessage()],
                $e->getCode() ?: Http::STATUS_FORBIDDEN,
            );
        }
    }
}

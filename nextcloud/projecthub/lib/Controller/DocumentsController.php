<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\DocumentsException;
use OCA\ProjectHub\Service\DocumentsService;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/** Office documents for a project. Both actions gate on requireMember() first (404 for non-members). */
class DocumentsController extends Controller {

    /** DocumentsException code => HTTP status. */
    private const STATUS = [
        'invalid_type' => Http::STATUS_BAD_REQUEST,
        'invalid_name' => Http::STATUS_BAD_REQUEST,
        'invalid_dir' => Http::STATUS_BAD_REQUEST,
        'forbidden' => Http::STATUS_FORBIDDEN,
        'no_folder' => Http::STATUS_NOT_FOUND,
        'office_unavailable' => Http::STATUS_SERVICE_UNAVAILABLE,
        'create_failed' => Http::STATUS_INTERNAL_SERVER_ERROR,
    ];

    public function __construct(
        string $appName,
        IRequest $request,
        private ProjectAccessService $access,
        private DocumentsService $documents,
        private LoggerInterface $logger,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function create(int $id, string $type = '', string $name = '', string $dir = ''): DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        try {
            return new DataResponse($this->documents->create($uid, $collective, $type, $name, $dir), Http::STATUS_CREATED);
        } catch (DocumentsException $e) {
            return new DataResponse(['error' => $e->errorCode], self::STATUS[$e->errorCode] ?? Http::STATUS_INTERNAL_SERVER_ERROR);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: documents create failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'create_failed'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    #[NoAdminRequired]
    public function explorer(int $id): DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        try {
            return new DataResponse($this->documents->explorer($uid, $collective));
        } catch (DocumentsException $e) {
            return new DataResponse(['error' => $e->errorCode], self::STATUS[$e->errorCode] ?? Http::STATUS_INTERNAL_SERVER_ERROR);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: explorer meta failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => true], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    #[NoAdminRequired]
    public function index(int $id): DataResponse {
        $uid = $this->userId;
        if ($uid === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            $collective = $this->access->requireMember($uid, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        try {
            return new DataResponse($this->documents->recent($uid, $collective));
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: documents list failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => true], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }
}

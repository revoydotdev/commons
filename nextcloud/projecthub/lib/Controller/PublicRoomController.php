<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\GroupAdminException;
use OCA\ProjectHub\Service\PublicRoomService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Talk's "Public link" button in a group's chat (Talk patch 0004). Every endpoint takes the
 * group chat's Talk token; only global admins get canManage and the link.
 */
class PublicRoomController extends Controller {
    public function __construct(
        string $appName,
        IRequest $request,
        private PublicRoomService $rooms,
        private LoggerInterface $logger,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function status(string $token = ''): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        return new DataResponse($this->rooms->status($this->userId, $token));
    }

    /** "Use Password" in the Public Link dialog: on = a new password (returned once), off = none. */
    #[NoAdminRequired]
    #[\OCP\AppFramework\Http\Attribute\UserRateLimit(limit: 30, period: 300)]
    public function password(string $token = '', bool $on = false): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            return new DataResponse($this->rooms->setUsePassword($this->userId, $token, $on));
        } catch (GroupAdminException $e) {
            return new DataResponse(['error' => $e->getMessage()], Http::STATUS_FORBIDDEN);
        } catch (\Throwable $e) {
            $this->logger->error('projecthub: public room password: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'Could not change the password'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }
}

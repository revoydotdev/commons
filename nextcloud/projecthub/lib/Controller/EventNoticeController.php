<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\EventNoticeException;
use OCA\ProjectHub\Service\EventNoticeService;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * The Calendar tab's "Email members" picker: who can be emailed, and the send itself; and the
 * addresses of invitees added to an existing event (written as ATTENDEEs by the browser).
 * Project members only; see EventNoticeService for what is checked before anything is sent.
 */
class EventNoticeController extends Controller {
    public function __construct(
        string $appName,
        IRequest $request,
        private EventNoticeService $notices,
        private ProjectAccessService $access,
        private LoggerInterface $logger,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function recipients(int $id): DataResponse {
        $c = $this->project($id);
        if ($c instanceof DataResponse) {
            return $c;
        }
        return new DataResponse($this->notices->recipients((string)$this->userId, $c));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 120, period: 300)]
    public function search(int $id, string $q = ''): DataResponse {
        $c = $this->project($id);
        if ($c instanceof DataResponse) {
            return $c;
        }
        try {
            return new DataResponse(['people' => $this->notices->search((string)$this->userId, $c, $q)]);
        } catch (EventNoticeException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
        }
    }

    /** @param list<string> $uids */
    #[NoAdminRequired]
    #[UserRateLimit(limit: 20, period: 600)]
    public function send(int $id, string $eventUid = '', array $uids = []): DataResponse {
        $c = $this->project($id);
        if ($c instanceof DataResponse) {
            return $c;
        }
        try {
            return new DataResponse($this->notices->send((string)$this->userId, $c, $eventUid, array_values(array_map('strval', $uids))));
        } catch (EventNoticeException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
        } catch (\Throwable $e) {
            $this->logger->error('projecthub: event notice: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'Could not send the emails'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    /**
     * Addresses for invitees being added to an existing event (EventNoticeService::addresses).
     * POST so the uids stay out of URLs and logs; CSRF-checked like every non-annotated route.
     *
     * @param list<string> $uids
     */
    #[NoAdminRequired]
    #[UserRateLimit(limit: 60, period: 600)]
    public function addresses(int $id, mixed $uids = [], mixed $emails = []): DataResponse {
        $c = $this->project($id);
        if ($c instanceof DataResponse) {
            return $c;
        }
        try {
            return new DataResponse($this->notices->addresses((string)$this->userId, $c, $uids, $emails));
        } catch (EventNoticeException $e) {
            return new DataResponse(['error' => $e->getMessage()], $e->getCode() ?: Http::STATUS_BAD_REQUEST);
        }
    }

    /** @return array<string, mixed>|DataResponse */
    private function project(int $id): array|DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        try {
            return $this->access->requireMember($this->userId, $id);
        } catch (NotMemberException) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
    }
}

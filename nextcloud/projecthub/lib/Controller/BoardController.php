<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\BoardException;
use OCA\ProjectHub\Service\BoardService;
use OCA\ProjectHub\Service\ColumnService;
use OCA\ProjectHub\Service\NotMemberException;
use OCA\ProjectHub\Service\ProjectAccessService;
use OCA\ProjectHub\Service\ProjectDataService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Message Board and hill chart endpoints. Every action resolves the project
 * through ProjectAccessService::requireMember() first; non-members and unknown
 * ids both get 404, exactly like ProjectController.
 */
class BoardController extends Controller {

    public function __construct(
        string $appName,
        IRequest $request,
        private ProjectAccessService $access,
        private BoardService $board,
        private ColumnService $columns,
        private ProjectDataService $dataService,
        private LoggerInterface $logger,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function index(int $id, int $limit = 3, int $before = 0): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->list($uid, $c, $limit, $before));
    }

    #[NoAdminRequired]
    public function show(int $id, int $postId): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->get($uid, $c, $postId));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 10, period: 60)]
    public function create(int $id, string $subject = '', string $message = '', array $notifyUids = [], bool $notifyEveryone = false, string $audience = ''): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->post(
            $uid, $c, $subject, $message, array_values($notifyUids), $notifyEveryone, $audience,
        ), Http::STATUS_CREATED);
    }

    /** The caller's own unsent new post for this group (one per person per group). */
    #[NoAdminRequired]
    public function draft(int $id): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->draft($uid, $c));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 60, period: 60)]
    public function saveDraft(int $id, string $subject = '', string $message = '', string $audience = 'active', array $picked = []): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->saveDraft($uid, $c, $subject, $message, $audience, $picked));
    }

    /** Members an author may pick for "+ add people", and whether "Everyone" is offered. */
    #[NoAdminRequired]
    public function notifyOptions(int $id): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->notifyOptions($uid, $c));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 30, period: 60)]
    public function comment(int $id, int $postId, string $text = ''): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->board->comment($uid, $c, $postId, $text), Http::STATUS_CREATED);
    }

    #[NoAdminRequired]
    public function destroy(int $id, int $postId): DataResponse {
        return $this->run($id, function (string $uid, array $c) use ($postId) {
            $this->board->delete($uid, $c, $postId);
            return [];
        }, Http::STATUS_NO_CONTENT);
    }

    /** Which Deck board is this project's (the kanban view then talks to Deck as the user). */
    #[NoAdminRequired]
    public function todos(int $id): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->dataService->todosRef($uid, $c));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 30, period: 60)]
    public function columnCreate(int $id, string $title = ''): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->columns->create($uid, $c, $title), Http::STATUS_CREATED);
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 60, period: 60)]
    public function columnRename(int $id, int $stackId, string $title = ''): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->columns->rename($uid, $c, $stackId, $title));
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 60, period: 60)]
    public function columnReorder(int $id, int $stackId, int $index = 0): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => ['columns' => $this->columns->reorder($uid, $c, $stackId, $index)]);
    }

    #[NoAdminRequired]
    #[UserRateLimit(limit: 20, period: 60)]
    public function columnDelete(int $id, int $stackId, string $disposition = '', int $targetStackId = 0): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->columns->delete(
            $uid, $c, $stackId, $disposition, $targetStackId > 0 ? $targetStackId : null,
        ));
    }

    #[NoAdminRequired]
    public function hill(int $id): DataResponse {
        return $this->run($id, fn(string $uid, array $c) => $this->dataService->hill($uid, $c));
    }

    /** @param callable(string, array):array $action */
    private function run(int $id, callable $action, int $okStatus = Http::STATUS_OK): DataResponse {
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
            return new DataResponse($action($uid, $collective), $okStatus);
        } catch (BoardException $e) {
            return new DataResponse(['error' => $e->errorCode], $e->status);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: board action failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'server_error'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }
}

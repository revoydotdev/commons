<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\ContextService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\IRequest;

/**
 * GET /api/context?app=<appid>&ref=<ref>: the project an app object belongs to,
 * for the project bar. 404 when it belongs to none or the caller is not a member
 * (the two are deliberately indistinguishable).
 */
class ContextController extends Controller {

    private const APPS = ['collectives', 'spreed', 'files', 'deck', 'calendar'];

    public function __construct(
        string $appName,
        IRequest $request,
        private ContextService $context,
        private ?string $userId,
    ) {
        parent::__construct($appName, $request);
    }

    #[NoAdminRequired]
    public function talkCalendars(string $token = ''): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        return new DataResponse($this->context->talkCalendars($this->userId, substr($token, 0, 64)));
    }

    #[NoAdminRequired]
    public function lookup(string $app = '', string $ref = ''): DataResponse {
        if ($this->userId === null) {
            return new DataResponse([], Http::STATUS_UNAUTHORIZED);
        }
        if (!in_array($app, self::APPS, true)) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        $found = $this->context->lookup($this->userId, $app, $ref);
        if ($found === null) {
            return new DataResponse([], Http::STATUS_NOT_FOUND);
        }
        return new DataResponse($found);
    }
}

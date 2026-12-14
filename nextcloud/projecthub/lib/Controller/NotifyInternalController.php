<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\BoardEventFeed;
use OCA\ProjectHub\Service\BoardRecipientPolicy;
use OCA\ProjectHub\Service\DigestCollector;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataResponse;
use OCP\IAppConfig;
use OCP\ICacheFactory;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Loopback API for the portal's member digest and immediate Message Board
 * email (spec project-notifications §4, §5.2, §5.5; WPs 1-B, 2-A). No Nextcloud session: every action first passes InternalApiController::guard()
 * with secret `projecthub notify_secret` (sensitive, >= 32 bytes) and kill
 * switch `projecthub email_mode` (default off, so nothing answers until an
 * operator turns it on).
 *
 * Request parameters are read only from the verified raw body, never from
 * IRequest's own parsing, so what was signed is what is used. The uid in a
 * body is never trusted on its own: DigestCollector re-checks the user and
 * their project membership for every item. Secrets and bodies are never logged.
 */
class NotifyInternalController extends InternalApiController {

    public function __construct(
        string $appName,
        IRequest $request,
        private DigestCollector $collector,
        private BoardEventFeed $feed,
        IAppConfig $appConfig,
        ICacheFactory $cacheFactory,
        LoggerInterface $logger,
    ) {
        parent::__construct($appName, $request, $appConfig, $cacheFactory, $logger);
    }

    /** POST {hour?: 5-22|null} -> {uids: list<string>} */
    #[PublicPage]
    #[NoCSRFRequired]
    public function digestRecipients(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $hour = $body['hour'] ?? null;
        if ($hour !== null && (!is_int($hour) || $hour < 0 || $hour > 23)) {
            return new DataResponse(['error' => 'bad_hour'], Http::STATUS_BAD_REQUEST);
        }
        return $this->run(fn() => ['uids' => $this->collector->recipients($hour)]);
    }

    /** POST {uid, from, to, notificationAfter?} -> the user's digest content, or {skip} */
    #[PublicPage]
    #[NoCSRFRequired]
    public function digestCollect(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $uid = self::uid($body['uid'] ?? null);
        $from = $body['from'] ?? null;
        $to = $body['to'] ?? null;
        $after = $body['notificationAfter'] ?? 0;
        if ($uid === null || !is_int($from) || !is_int($to) || !is_int($after) || $after < 0) {
            return new DataResponse(['error' => 'bad_request'], Http::STATUS_BAD_REQUEST);
        }
        try {
            return new DataResponse($this->collector->collect($uid, $from, $to, $after));
        } catch (\InvalidArgumentException $e) {
            return new DataResponse(['error' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
        } catch (\Throwable $e) {
            $this->logger->error('projecthub: digest collect failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'collect_failed'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    /** POST {uid, action: get|unsubscribe|digest, scope: "*"|"<collectiveId>"} */
    #[PublicPage]
    #[NoCSRFRequired]
    public function prefs(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $uid = self::uid($body['uid'] ?? null);
        $action = $body['action'] ?? null;
        $scope = $body['scope'] ?? null;
        if (is_int($scope)) {
            $scope = (string)$scope;
        }
        if ($uid === null || !in_array($action, ['get', 'unsubscribe', 'digest'], true) || !is_string($scope)) {
            return new DataResponse(['error' => 'bad_request'], Http::STATUS_BAD_REQUEST);
        }
        try {
            $out = $this->collector->preferences($uid, $action, $scope);
        } catch (\Throwable $e) {
            $this->logger->error('projecthub: notify prefs failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'prefs_failed'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
        if ($out['ok'] !== true) {
            return new DataResponse(['error' => $out['reason']], $out['reason'] === 'no_user' ? Http::STATUS_NOT_FOUND : Http::STATUS_BAD_REQUEST);
        }
        return new DataResponse($out);
    }

    /**
     * POST {postAfter: int|null, commentAfter: int|null, limit?: 1-500}
     * -> {events: [{key, kind, id, postId, projectIds, authorUid, ts}], postCursor, commentCursor, more}
     */
    #[PublicPage]
    #[NoCSRFRequired]
    public function events(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $postAfter = BoardRecipientPolicy::cursor($body['postAfter'] ?? null);
        $commentAfter = BoardRecipientPolicy::cursor($body['commentAfter'] ?? null);
        $limit = BoardRecipientPolicy::feedLimit($body['limit'] ?? null);
        if ($postAfter === false || $commentAfter === false || $limit === false) {
            return new DataResponse(['error' => 'bad_request'], Http::STATUS_BAD_REQUEST);
        }
        return $this->run(fn() => $this->feed->events($postAfter, $commentAfter, $limit));
    }

    /** POST {eventKey: "board_post:<id>"|"board_comment:<id>"} -> recipients and content, or {gone: true} */
    #[PublicPage]
    #[NoCSRFRequired]
    public function collect(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $key = $body['eventKey'] ?? null;
        if (BoardRecipientPolicy::parseEventKey($key) === null) {
            return new DataResponse(['error' => 'bad_event_key'], Http::STATUS_BAD_REQUEST);
        }
        return $this->run(fn() => $this->feed->collect($key));
    }

    /** GET (signs an empty body) -> {ok, mode, collectives, announcementCenter} */
    #[PublicPage]
    #[NoCSRFRequired]
    public function health(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        return new DataResponse([
            'ok' => true,
            'mode' => $this->mode(),
            'collectives' => class_exists('OCA\\Collectives\\Service\\CollectiveService'),
            'announcementCenter' => class_exists('OCA\\AnnouncementCenter\\Manager'),
        ]);
    }

    protected function secretKey(): string {
        return 'notify_secret';
    }

    /** `projecthub email_mode`: anything but unset/''/'off' enables the API. */
    protected function mode(): string {
        $mode = trim($this->appConfig->getValueString('projecthub', 'email_mode', 'off'));
        return $mode === '' ? 'off' : $mode;
    }
}

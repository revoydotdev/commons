<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\BoardRecipientPolicy;
use OCA\ProjectHub\Service\EmailReplyPoster;
use OCA\ProjectHub\Service\ReplyTokenService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataResponse;
use OCP\IAppConfig;
use OCP\ICacheFactory;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Loopback endpoint the portal calls for each inbound reply to a Board
 * email (spec project-notifications §5.5; WP 3-A). Same guard as the notify
 * API, but with its own secret `projecthub email_reply_secret` (this one
 * writes as a user, so it is rotated separately) and its own kill switch
 * `projecthub email_reply_mode` (off | pilot | on, default off: 503).
 *
 * Every refusal is a 200 with a typed outcome, so the portal can tell the
 * sender what happened without guessing from a status code.
 */
class EmailReplyController extends InternalApiController {

    public function __construct(
        string $appName,
        IRequest $request,
        private EmailReplyPoster $poster,
        IAppConfig $appConfig,
        ICacheFactory $cacheFactory,
        LoggerInterface $logger,
    ) {
        parent::__construct($appName, $request, $appConfig, $cacheFactory, $logger);
    }

    /**
     * POST {token, from, text, inboundHash, attachmentCount?}
     * -> {outcome, commentId?, postId?, project?: {id, name}, postUrl?, participateUrl?}
     */
    #[PublicPage]
    #[NoCSRFRequired]
    public function post(): DataResponse {
        $body = null;
        if (($denied = $this->guard($body)) !== null) {
            return $denied;
        }
        $token = $body['token'] ?? null;
        $from = $body['from'] ?? null;
        $text = $body['text'] ?? null;
        $inboundHash = $body['inboundHash'] ?? null;
        $attachments = $body['attachmentCount'] ?? 0;
        if (!is_string($token) || !is_string($from) || $from === '' || strlen($from) > 320 || !is_string($text)
            || strlen($text) > 200000 || !EmailReplyPoster::validInboundHash($inboundHash)
            || !is_int($attachments) || $attachments < 0) {
            return new DataResponse(['error' => 'bad_request'], Http::STATUS_BAD_REQUEST);
        }
        if (!ReplyTokenService::validFormat($token)) {
            return new DataResponse(['outcome' => EmailReplyPoster::TOKEN_INVALID]);
        }
        return $this->run(fn() => $this->poster->post($token, $from, $text, $inboundHash, $attachments));
    }

    protected function secretKey(): string {
        return 'email_reply_secret';
    }

    /** `projecthub email_reply_mode`: off (default) | pilot | on. */
    protected function mode(): string {
        return BoardRecipientPolicy::replyMode($this->appConfig->getValueString('projecthub', 'email_reply_mode', 'off'));
    }
}

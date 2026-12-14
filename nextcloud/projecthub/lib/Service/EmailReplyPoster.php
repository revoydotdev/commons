<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\EventDispatcher\IEventDispatcher;
use OCP\IConfig;
use OCP\IGroupManager;
use OCP\IUserManager;
use OCP\Log\Audit\CriticalActionPerformedEvent;
use Psr\Log\LoggerInterface;

/**
 * Posts an email reply as a Board comment by its token's user (spec
 * project-notifications §5.5, reply §5-§8; WP 3-A). The portal has already
 * parsed the message and stripped the quoted text; it sends the token from
 * the reply address, the From address, the new text, a hash of the inbound
 * Message-ID and the attachment count. Everything that grants permission is
 * evaluated here, now, never taken from the token or the portal:
 *
 *   token known, not revoked or used up, not expired, for a Board post;
 *   From matches the address the token was sent to;
 *   reply by email switched on for this user (mode on, or pilot and listed);
 *   the user exists and is enabled;
 *   the post still exists in a project that is not archived, and the user
 *   is still in that project's collective;
 *   the user may write there (observers get forbidden_observer and a link);
 *   comments are open; the text is non-empty and within the comment limit.
 *
 * outcomeFor() is the pure order of those checks. The comment is written by
 * BoardService::commentAs() as the user, so the usual in-app notifications
 * and the next notify/collect fan it out to everyone but the replier. One
 * inbound message posts at most once (unique inbound_hash).
 */
class EmailReplyPoster {

    public const SUFFIX = "\n\n(sent by email)";

    public const POSTED = 'posted';
    public const POSTED_ATTACHMENTS_DROPPED = 'posted_attachments_dropped';
    public const DUPLICATE = 'duplicate';
    public const DISABLED = 'disabled';
    public const TOKEN_INVALID = 'token_invalid';
    public const TOKEN_EXPIRED = 'token_expired';
    public const SENDER_MISMATCH = 'sender_mismatch';
    public const UNSUPPORTED_TYPE = 'unsupported_type';
    public const FORBIDDEN = 'forbidden';
    public const FORBIDDEN_OBSERVER = 'forbidden_observer';
    public const COMMENTS_CLOSED = 'comments_closed';
    public const EMPTY_BODY = 'empty_body';
    public const TOO_LONG = 'too_long';

    private const APP = 'projecthub';

    public function __construct(
        private ReplyTokenService $tokens,
        private BoardEventFeed $feed,
        private BoardService $board,
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private IUserManager $users,
        private IGroupManager $groups,
        private IConfig $config,
        private IEventDispatcher $dispatcher,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * The first failing check, or null when the reply may be posted. Facts
     * not yet gathered are never consulted, because an earlier one failed.
     *
     * @param array{found:bool, duplicate:bool, state:string, objectType:string, senderMatches:bool,
     *              replyEnabled:bool, userEnabled:bool, project:bool, circle:bool, mayReply:bool,
     *              commentsAllowed:bool, body:?string} $f
     */
    public static function outcomeFor(array $f): ?string {
        if (!$f['found']) {
            return self::TOKEN_INVALID;
        }
        if ($f['duplicate']) {
            return self::DUPLICATE;
        }
        if ($f['state'] === ReplyTokenService::STATE_EXPIRED) {
            return self::TOKEN_EXPIRED;
        }
        if ($f['state'] !== ReplyTokenService::STATE_OK) {
            return self::TOKEN_INVALID;
        }
        if ($f['objectType'] !== ReplyTokenService::OBJECT_BOARD_POST) {
            return self::UNSUPPORTED_TYPE;
        }
        if (!$f['senderMatches']) {
            return self::SENDER_MISMATCH;
        }
        if (!$f['replyEnabled']) {
            return self::DISABLED;
        }
        if (!$f['userEnabled'] || !$f['project'] || !$f['circle']) {
            return self::FORBIDDEN;
        }
        if (!$f['mayReply']) {
            return self::FORBIDDEN_OBSERVER;
        }
        if (!$f['commentsAllowed']) {
            return self::COMMENTS_CLOSED;
        }
        return $f['body'];
    }

    /**
     * The reply text as it will be posted, or the refusal for it. "@all" and
     * "@here" are broken with a zero-width space so a reply cannot ping a room.
     *
     * @return array{text:string, error:?string}
     */
    public static function replyText(string $raw): array {
        $text = BoardPolicy::clean($raw);
        $text = preg_replace('/(?<![\w.+-])@(all|here)\b/i', "@\u{200B}$1", $text) ?? $text;
        $invalid = BoardPolicy::validateComment($text, self::SUFFIX);
        return [
            'text' => $text,
            'error' => match ($invalid) {
                null => null,
                'text_too_long' => self::TOO_LONG,
                default => self::EMPTY_BODY,
            },
        ];
    }

    public static function validInboundHash(mixed $v): bool {
        return is_string($v) && preg_match('/^[0-9a-f]{64}$/', $v) === 1;
    }

    /**
     * @return array{outcome:string, commentId?:int, postId?:int, project?:array{id:int, name:string},
     *               postUrl?:string, participateUrl?:string}
     */
    public function post(string $token, string $from, string $text, string $inboundHash, int $attachmentCount): array {
        $now = time();
        $f = [
            'found' => false, 'duplicate' => false, 'state' => '', 'objectType' => '', 'senderMatches' => false,
            'replyEnabled' => false, 'userEnabled' => false, 'project' => false, 'circle' => false,
            'mayReply' => false, 'commentsAllowed' => false, 'body' => null,
        ];
        $row = ReplyTokenService::validFormat($token) ? $this->tokens->find($token) : null;
        if ($row === null) {
            return $this->refuse($f, null);
        }
        $f['found'] = true;
        $ref = ReplyTokenService::logRef((string)$row['token_hash']);
        $uid = (string)$row['uid'];
        $prior = $this->tokens->findReply($inboundHash);
        if ($prior !== null) {
            $f['duplicate'] = true;
            $out = $this->refuse($f, $ref);
            if ($prior['post_ref'] !== null && ctype_digit((string)$prior['post_ref'])) {
                $out['commentId'] = (int)$prior['post_ref'];
            }
            return $out;
        }
        $f['state'] = ReplyTokenService::state($row, $now);
        $f['objectType'] = (string)$row['object_type'];
        $f['senderMatches'] = hash_equals((string)$row['recipient_email'], ReplyTokenService::canonicalEmail($from));
        $f['replyEnabled'] = BoardRecipientPolicy::replyEnabledFor(
            BoardRecipientPolicy::replyMode($this->config->getAppValue(self::APP, 'email_reply_mode', 'off')),
            BoardRecipientPolicy::pilotUids($this->config->getAppValue(self::APP, 'email_reply_pilot_uids', '[]')),
            $uid,
        );
        // The token-level checks first; the later facts are assumed to pass here.
        if (self::outcomeFor(array_merge($f, ['userEnabled' => true, 'project' => true, 'circle' => true, 'mayReply' => true, 'commentsAllowed' => true])) !== null) {
            return $this->refuse($f, $ref);
        }

        $user = $this->users->get($uid);
        $f['userEnabled'] = $user !== null && $user->isEnabled();
        $postId = ctype_digit((string)$row['object_id']) ? (int)$row['object_id'] : 0;
        $projectId = $postId > 0 ? $this->feed->projectForPost($postId)['id'] : null;
        $f['project'] = $projectId !== null;
        $c = $f['userEnabled'] && $projectId !== null ? $this->collectives->findForUser($uid, $projectId) : null;
        $f['circle'] = $c !== null;
        if ($c === null) {
            return $this->refuse($f, $ref);
        }
        $replierGroups = array_values($this->groups->getUserGroupIds($user));
        $f['mayReply'] = BoardRecipientPolicy::mayReply(
            $this->resolver->groupsFor($projectId),
            $replierGroups,
            // Local admin group only; isAdmin() is true for every site-admins silo admin (ldapAdminGroup).
            in_array('admin', $replierGroups, true),
        );
        $context = [
            'postId' => $postId,
            'project' => ['id' => $projectId, 'name' => (string)($c['name'] ?? '')],
            'postUrl' => $this->feed->postUrl($projectId, $postId),
            'participateUrl' => $this->feed->projectUrl($projectId),
        ];
        // Comments open is checked by commentAs(); assume open for the pure order here.
        $f['commentsAllowed'] = true;
        $body = self::replyText($text);
        $f['body'] = $body['error'];
        if (self::outcomeFor($f) !== null) {
            return $this->refuse($f, $ref) + $context;
        }

        if (!$this->tokens->claimReply($inboundHash, $row, $now)) {
            return ['outcome' => self::DUPLICATE] + $context;
        }
        try {
            $comment = $this->board->commentAs($uid, $c, $postId, $body['text'], self::SUFFIX)['comment'];
        } catch (BoardException $e) {
            $this->tokens->releaseReply($inboundHash);
            $outcome = match ($e->errorCode) {
                'comments_closed' => self::COMMENTS_CLOSED,
                'project_read_only' => self::FORBIDDEN_OBSERVER,
                'text_too_long' => self::TOO_LONG,
                'text_required' => self::EMPTY_BODY,
                default => self::FORBIDDEN,
            };
            $this->logger->info('projecthub: email reply refused: ' . $outcome . ' token ' . $ref);
            return ['outcome' => $outcome] + $context;
        } catch (\Throwable $e) {
            $this->tokens->releaseReply($inboundHash);
            throw $e;
        }
        $commentId = (int)$comment['id'];
        $this->tokens->completeReply($inboundHash, (string)$commentId);
        if (!$this->tokens->recordUse((int)$row['id'], $now)) {
            $this->logger->warning('projecthub: email reply posted on a token used up concurrently: token ' . $ref);
        }
        $this->dispatcher->dispatchTyped(new CriticalActionPerformedEvent(
            'Board comment %s posted by email reply as user %s on post %s (token %s)',
            ['commentId' => $commentId, 'uid' => $uid, 'postId' => $postId, 'token' => $ref],
        ));
        $this->logger->info('projecthub: email reply posted: comment ' . $commentId . ' token ' . $ref);
        return [
            'outcome' => $attachmentCount > 0 ? self::POSTED_ATTACHMENTS_DROPPED : self::POSTED,
            'commentId' => $commentId,
        ] + $context;
    }

    /** @return array{outcome:string} */
    private function refuse(array $f, ?string $ref): array {
        $outcome = self::outcomeFor($f) ?? self::FORBIDDEN;
        $this->logger->info('projecthub: email reply refused: ' . $outcome . ($ref !== null ? ' token ' . $ref : ''));
        return ['outcome' => $outcome];
    }
}

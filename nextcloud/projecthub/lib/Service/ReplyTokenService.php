<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\DB\Exception as DbException;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * Reply-by-email tokens (spec project-notifications §5.5, reply §8; WP 3-A).
 *
 * A token is 128 random bits, written as 26 lowercase base32 characters
 * [a-z2-7] so it survives the local part of a reply address. Only its
 * sha256 is stored. Each token is bound to one user, one recipient address
 * and one Board post, expires after 14 days and can post at most 10 times.
 * Permission is not stored: EmailReplyPoster evaluates it when the reply
 * arrives. The plaintext token is returned once, from mint(), and never
 * logged; logs carry logRef(), the first 8 hex characters of the hash.
 *
 * The static helpers are pure (tests/php/reply-harness.php runs them).
 */
class ReplyTokenService {

    public const TABLE = 'projecthub_reply_tokens';
    public const POSTS_TABLE = 'projecthub_reply_posts';

    public const OBJECT_BOARD_POST = 'board_post';

    public const TTL = 14 * 86400;
    public const MAX_USES = 10;
    /** Rows are kept this long after expiry so a late reply still gets "expired", then purged. */
    public const PURGE_AFTER = 30 * 86400;

    public const STATE_OK = 'ok';
    public const STATE_REVOKED = 'revoked';
    public const STATE_EXPIRED = 'expired';
    public const STATE_EXHAUSTED = 'exhausted';

    private const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

    public function __construct(
        private IDBConnection $db,
    ) {
    }

    /** 16 random bytes as 26 base32 characters (the top two bits of the first are zero). */
    public static function generate(): string {
        return self::base32(random_bytes(16));
    }

    /** Big-endian base32 of a 128-bit value, left-padded to 26 characters. */
    public static function base32(string $bytes): string {
        $bits = '';
        foreach (str_split($bytes) as $ch) {
            $bits .= str_pad(decbin(ord($ch)), 8, '0', STR_PAD_LEFT);
        }
        $bits = str_pad($bits, 130, '0', STR_PAD_LEFT);
        $out = '';
        foreach (str_split($bits, 5) as $chunk) {
            $out .= self::ALPHABET[bindec($chunk)];
        }
        return $out;
    }

    public static function validFormat(mixed $token): bool {
        return is_string($token) && preg_match('/^[a-z2-7]{26}$/', $token) === 1;
    }

    public static function hash(string $token): string {
        return hash('sha256', $token);
    }

    /** What a log line may carry about a token. */
    public static function logRef(string $hash): string {
        return substr($hash, 0, 8);
    }

    /**
     * Compare-friendly address: trimmed, lowercased; Gmail local parts lose
     * their dots and googlemail.com becomes gmail.com. Plus tags are kept
     * (they are a different address to most providers).
     */
    public static function canonicalEmail(string $email): string {
        $email = strtolower(trim($email));
        $at = strrpos($email, '@');
        if ($at === false) {
            return $email;
        }
        $local = substr($email, 0, $at);
        $domain = substr($email, $at + 1);
        if ($domain === 'googlemail.com') {
            $domain = 'gmail.com';
        }
        if ($domain === 'gmail.com') {
            $local = str_replace('.', '', $local);
        }
        return $local . '@' . $domain;
    }

    /** @param array{expires_at:mixed, use_count:mixed, max_uses:mixed, revoked_at:mixed} $row */
    public static function state(array $row, int $now): string {
        if ($row['revoked_at'] !== null) {
            return self::STATE_REVOKED;
        }
        if ((int)$row['expires_at'] <= $now) {
            return self::STATE_EXPIRED;
        }
        if ((int)$row['use_count'] >= (int)$row['max_uses']) {
            return self::STATE_EXHAUSTED;
        }
        return self::STATE_OK;
    }

    /**
     * A new token for one recipient of one event. Earlier tokens for the same
     * (event, user) stay valid: a retried collect must not break a reply link
     * already sent.
     *
     * @return string the plaintext token (the only time it exists)
     */
    public function mint(string $uid, string $email, int $postId, ?int $parentId, string $eventKey, int $now): string {
        $token = self::generate();
        $qb = $this->db->getQueryBuilder();
        $qb->insert(self::TABLE)->values([
            'token_hash' => $qb->createNamedParameter(self::hash($token)),
            'uid' => $qb->createNamedParameter($uid),
            'recipient_email' => $qb->createNamedParameter(mb_substr(self::canonicalEmail($email), 0, 255)),
            'object_type' => $qb->createNamedParameter(self::OBJECT_BOARD_POST),
            'object_id' => $qb->createNamedParameter((string)$postId),
            'parent_id' => $qb->createNamedParameter($parentId === null ? null : (string)$parentId),
            'event_key' => $qb->createNamedParameter($eventKey),
            'created_at' => $qb->createNamedParameter($now, IQueryBuilder::PARAM_INT),
            'expires_at' => $qb->createNamedParameter($now + self::TTL, IQueryBuilder::PARAM_INT),
            'use_count' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
            'max_uses' => $qb->createNamedParameter(self::MAX_USES, IQueryBuilder::PARAM_INT),
        ])->executeStatement();
        return $token;
    }

    /** The stored row for a plaintext token, or null. */
    public function find(string $token): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('*')->from(self::TABLE)
            ->where($qb->expr()->eq('token_hash', $qb->createNamedParameter(self::hash($token))))
            ->setMaxResults(1);
        $res = $qb->executeQuery();
        $row = $res->fetch();
        $res->closeCursor();
        return is_array($row) ? $row : null;
    }

    /** Count one successful use; false when another reply took the last use first. */
    public function recordUse(int $tokenId, int $now): bool {
        $qb = $this->db->getQueryBuilder();
        $qb->update(self::TABLE)
            ->set('use_count', $qb->createFunction('use_count + 1'))
            ->set('last_used_at', $qb->createNamedParameter($now, IQueryBuilder::PARAM_INT))
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($tokenId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->lt('use_count', 'max_uses'))
            ->andWhere($qb->expr()->isNull('revoked_at'));
        return $qb->executeStatement() === 1;
    }

    /** The reply already recorded for an inbound message, or null. */
    public function findReply(string $inboundHash): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('*')->from(self::POSTS_TABLE)
            ->where($qb->expr()->eq('inbound_hash', $qb->createNamedParameter($inboundHash)))
            ->setMaxResults(1);
        $res = $qb->executeQuery();
        $row = $res->fetch();
        $res->closeCursor();
        return is_array($row) ? $row : null;
    }

    /**
     * Claim an inbound message before posting it. false when the same message
     * was claimed already (a webhook retry racing the first delivery).
     */
    public function claimReply(string $inboundHash, array $token, int $now): bool {
        $qb = $this->db->getQueryBuilder();
        $qb->insert(self::POSTS_TABLE)->values([
            'inbound_hash' => $qb->createNamedParameter($inboundHash),
            'token_id' => $qb->createNamedParameter((int)$token['id'], IQueryBuilder::PARAM_INT),
            'uid' => $qb->createNamedParameter((string)$token['uid']),
            'object_type' => $qb->createNamedParameter((string)$token['object_type']),
            'object_id' => $qb->createNamedParameter((string)$token['object_id']),
            'post_ref' => $qb->createNamedParameter(null),
            'created_at' => $qb->createNamedParameter($now, IQueryBuilder::PARAM_INT),
        ]);
        try {
            $qb->executeStatement();
            return true;
        } catch (DbException $e) {
            if ($e->getReason() === DbException::REASON_UNIQUE_CONSTRAINT_VIOLATION) {
                return false;
            }
            throw $e;
        }
    }

    public function completeReply(string $inboundHash, string $postRef): void {
        $qb = $this->db->getQueryBuilder();
        $qb->update(self::POSTS_TABLE)
            ->set('post_ref', $qb->createNamedParameter($postRef))
            ->where($qb->expr()->eq('inbound_hash', $qb->createNamedParameter($inboundHash)))
            ->executeStatement();
    }

    /** Release a claim whose post did not happen, so a later retry can post. */
    public function releaseReply(string $inboundHash): void {
        $qb = $this->db->getQueryBuilder();
        $qb->delete(self::POSTS_TABLE)
            ->where($qb->expr()->eq('inbound_hash', $qb->createNamedParameter($inboundHash)))
            ->andWhere($qb->expr()->isNull('post_ref'))
            ->executeStatement();
    }

    /**
     * Delete tokens expired more than PURGE_AFTER ago, and reply records old
     * enough that no live token can still produce them.
     *
     * @return int token rows removed
     */
    public function purge(int $now): int {
        $qb = $this->db->getQueryBuilder();
        $qb->delete(self::TABLE)
            ->where($qb->expr()->lt('expires_at', $qb->createNamedParameter($now - self::PURGE_AFTER, IQueryBuilder::PARAM_INT)));
        $removed = $qb->executeStatement();
        $qb = $this->db->getQueryBuilder();
        $qb->delete(self::POSTS_TABLE)
            ->where($qb->expr()->lt('created_at', $qb->createNamedParameter($now - self::TTL - self::PURGE_AFTER, IQueryBuilder::PARAM_INT)));
        $qb->executeStatement();
        return $removed;
    }
}

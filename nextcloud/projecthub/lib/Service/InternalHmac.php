<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Authentication for the loopback portal -> ProjectHub internal API
 * (spec project-notifications §5.5 "Secrets"). Pure: no Nextcloud classes.
 *
 * The portal sends, on every call:
 *   X-ProjectHub-Timestamp: <unix seconds>
 *   X-ProjectHub-Signature: hex(HMAC-SHA256(secret, "<timestamp>.<raw request body>"))
 * A GET has an empty body, so it signs "<timestamp>.".
 *
 * verify() checks the secret is configured (>= 32 bytes), the timestamp is
 * within SKEW seconds of now, and compares signatures in constant time. The
 * controller adds the other two gates: the peer must be loopback, and a
 * signature may be used only once (replayKey() in a shared cache for
 * REPLAY_TTL seconds, which outlives the skew window).
 */
final class InternalHmac {

    public const HEADER_TIMESTAMP = 'X-ProjectHub-Timestamp';
    public const HEADER_SIGNATURE = 'X-ProjectHub-Signature';
    public const SKEW = 120;
    public const REPLAY_TTL = 2 * self::SKEW + 10;
    public const MIN_SECRET_BYTES = 32;

    public const OK = '';
    public const NOT_CONFIGURED = 'not_configured';
    public const BAD_TIMESTAMP = 'bad_timestamp';
    public const STALE = 'stale';
    public const BAD_SIGNATURE = 'bad_signature';

    public static function sign(string $secret, string $timestamp, string $body): string {
        return hash_hmac('sha256', $timestamp . '.' . $body, $secret);
    }

    public static function configured(string $secret): bool {
        return strlen($secret) >= self::MIN_SECRET_BYTES;
    }

    /** @return string self::OK or one of the failure codes */
    public static function verify(string $secret, string $timestamp, string $signature, string $body, int $now, int $skew = self::SKEW): string {
        if (!self::configured($secret)) {
            return self::NOT_CONFIGURED;
        }
        if (preg_match('/^\d{1,12}$/', $timestamp) !== 1) {
            return self::BAD_TIMESTAMP;
        }
        if (abs($now - (int)$timestamp) > $skew) {
            return self::STALE;
        }
        $signature = strtolower(trim($signature));
        if (preg_match('/^[0-9a-f]{64}$/', $signature) !== 1) {
            return self::BAD_SIGNATURE;
        }
        // Always compute and compare, so a wrong signature costs the same as a right one.
        if (!hash_equals(self::sign($secret, $timestamp, $body), $signature)) {
            return self::BAD_SIGNATURE;
        }
        return self::OK;
    }

    /** Cache key that marks a signature as used. Never contains the signature itself. */
    public static function replayKey(string $signature): string {
        return 'sig-' . hash('sha256', strtolower(trim($signature)));
    }

    /** 127.0.0.0/8, ::1 and IPv4-mapped loopback. Anything else, including '', is not loopback. */
    public static function isLoopback(string $ip): bool {
        $ip = trim($ip);
        if ($ip === '::1') {
            return true;
        }
        if (str_starts_with(strtolower($ip), '::ffff:')) {
            $ip = substr($ip, 7);
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
            return false;
        }
        return str_starts_with($ip, '127.');
    }
}

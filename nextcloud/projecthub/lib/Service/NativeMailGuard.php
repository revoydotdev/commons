<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IDBConnection;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * Detects a person who switched Nextcloud's own notification email on (Personal
 * settings → Notifications → "Send email reminders"), and switches it back off on
 * request (spec §3). The admin default `notifications setting_batchtime` is unset
 * (= never), so a row with batch_time 0 or 5 (= follow the admin default) sends nothing;
 * any other value means the person armed it.
 *
 * Reads oc_notifications_settings directly. Writing goes through the notifications app's
 * SettingsMapper, which is not public API: on the NC 35 check list (spec R7).
 */
class NativeMailGuard {

    /** notifications Settings::EMAIL_SEND_OFF / EMAIL_SEND_DEFAULT */
    public const BATCH_OFF = 0;
    public const BATCH_DEFAULT = 5;
    private const MAPPER = 'OCA\\Notifications\\Model\\SettingsMapper';

    public function __construct(
        private IDBConnection $db,
        private LoggerInterface $logger,
    ) {
    }

    /** Pure: null = no settings row. */
    public static function isArmed(?int $batchTime): bool {
        return $batchTime !== null && $batchTime !== self::BATCH_OFF && $batchTime !== self::BATCH_DEFAULT;
    }

    /** batch_time for a user, or null when there is no row or the table cannot be read. */
    public function batchTime(string $uid): ?int {
        try {
            $qb = $this->db->getQueryBuilder();
            $qb->select('batch_time')
                ->from('notifications_settings')
                ->where($qb->expr()->eq('user_id', $qb->createNamedParameter($uid)))
                ->setMaxResults(1);
            $res = $qb->executeQuery();
            $v = $res->fetchOne();
            $res->closeCursor();
            return $v === false || $v === null ? null : (int)$v;
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: native mail lookup failed: ' . $e->getMessage(), ['exception' => $e]);
            return null;
        }
    }

    public function isArmedFor(string $uid): bool {
        return self::isArmed($this->batchTime($uid));
    }

    /**
     * "Let group settings handle email": set the person's native batch setting to off.
     * Only touches an existing armed row (getSettingsByUser would insert one otherwise).
     * Returns true when native mail is off afterwards.
     */
    public function disarm(string $uid): bool {
        if (!$this->isArmedFor($uid)) {
            return true;
        }
        try {
            $mapper = Server::get(self::MAPPER);
            $mapper->setBatchSettingForUser($mapper->getSettingsByUser($uid), self::BATCH_OFF);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: could not switch native notification mail off: ' . $e->getMessage(), ['exception' => $e]);
            return false;
        }
        return !$this->isArmedFor($uid);
    }
}

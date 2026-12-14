<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Migration;

use OCA\ProjectHub\Service\RecordingSettingsService;
use OCA\ProjectHub\Service\ResourceResolver;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\Migration\IOutput;
use OCP\Migration\IRepairStep;
use Psr\Log\LoggerInterface;

/**
 * Recording settings saved before the per-room mirror existed (`recording.<collectiveId>` only, old
 * shape without `group`) never reached Talk's auto-record listener, which reads
 * `recording.room.<talkToken>`. This post-migration step runs on every app upgrade and on
 * `occ maintenance:repair`, and writes the mirror. It is idempotent: a second run changes nothing.
 * RecordingSettingsService::status() repeats the same repair lazily per group as a safety net.
 */
class BackfillRecordingRoomMirror implements IRepairStep {
    public function __construct(
        private IConfig $config,
        private IDBConnection $db,
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
    ) {
    }

    public function getName(): string {
        return 'Mirror existing ProjectHub recording settings onto their Talk rooms';
    }

    public function run(IOutput $output): void {
        $done = 0;
        foreach ($this->config->getAppKeys('projecthub') as $key) {
            if (!preg_match('/^recording\.(\d+)$/', $key, $m)) {
                continue;
            }
            $id = (int)$m[1];
            try {
                $name = $this->collectiveName($id);
                if ($name === null) {
                    $output->warning("recording.$id: collective not found, skipped");
                    continue;
                }
                $token = $this->resolver->talkRoom(['id' => $id, 'name' => $name])['token'] ?? null;
                if ($token === null) {
                    $output->warning("recording.$id: no Talk room for \"$name\", skipped");
                    continue;
                }
                $stored = $this->config->getAppValue('projecthub', $key, '');
                $canonical = RecordingSettingsService::normalize($stored, $name);
                if ($canonical === null) {
                    continue;
                }
                if ($canonical !== $stored) {
                    $this->config->setAppValue('projecthub', $key, $canonical);
                }
                $mirrorKey = 'recording.room.' . $token;
                if ($this->config->getAppValue('projecthub', $mirrorKey, '') !== $canonical) {
                    $this->config->setAppValue('projecthub', $mirrorKey, $canonical);
                    $done++;
                    $output->info("recording.$id -> $mirrorKey");
                }
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: recording mirror backfill failed for ' . $key . ': ' . $e->getMessage(), ['exception' => $e]);
                $output->warning("recording.$id: " . $e->getMessage());
            }
        }
        $output->info("recording settings mirrored onto $done Talk room(s)");
    }

    /** The collective's name (its circle's name), no user context needed. */
    private function collectiveName(int $id): ?string {
        $qb = $this->db->getQueryBuilder();
        $qb->select('ci.name')
            ->from('collectives', 'c')
            ->innerJoin('c', 'circles_circle', 'ci', $qb->expr()->eq('ci.unique_id', 'c.circle_unique_id'))
            ->where($qb->expr()->eq('c.id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
            ->setMaxResults(1);
        $res = $qb->executeQuery();
        $name = $res->fetchOne();
        $res->closeCursor();
        return is_string($name) && $name !== '' ? $name : null;
    }
}

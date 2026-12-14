<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;
use OCP\IUser;
use OCP\IUserManager;

/**
 * Writes imported Basecamp messages and comments straight into the Announcement
 * Center and comments tables.
 *
 * Deliberately NOT Manager::announce() and NOT ICommentsManager::save(): announce()
 * queues NotificationQueueJob (notifies every group member, optionally emails them)
 * and save() dispatches comment events (mention notifications, activity). Here the
 * rows are inserted directly with announcement_not_types = 0 and no background job is
 * queued, and ProjectHub's own comment notifier only runs inside BoardService::comment().
 * Nothing about an import can notify anyone.
 *
 * Every created row is recorded in ph_board_import (Basecamp id -> Nextcloud id), which
 * makes re-runs no-ops and lets rollback remove exactly what an import made.
 */
class BoardImporter {

    public const LEDGER = 'ph_board_import';

    /** @var array<string, ?string>|null */
    private ?array $emailIndex = null;
    /** @var array<string, ?string>|null */
    private ?array $nameIndex = null;
    /** @var array<string, string> */
    private array $overrides = [];

    public function __construct(
        private IDBConnection $db,
        private IUserManager $users,
        private ResourceResolver $resolver,
    ) {
    }

    public function ledgerExists(): bool {
        try {
            $qb = $this->db->getQueryBuilder();
            $qb->select($qb->func()->count('*'))->from(self::LEDGER)->setMaxResults(1);
            $r = $qb->executeQuery();
            $r->closeCursor();
            return true;
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * @param array<string, mixed> $bundle validated by BoardImportPlanner::validateBundle()
     * @return array<string, mixed> counts and details for the report
     */
    public function import(array $bundle, string $fallbackUid, bool $dryRun, bool $update, string $batch, array $authorMap = []): array {
        $this->overrides = array_filter($authorMap, fn($uid): bool => is_string($uid) && $this->users->userExists($uid));
        $cid = (int)$bundle['collectiveId'];
        $groups = $this->resolver->groupsFor($cid);
        $res = [
            'collectiveId' => $cid, 'bcProject' => $bundle['bcName'] ?? null, 'groups' => $groups,
            'messages' => ['new' => 0, 'existing' => 0, 'updated' => 0],
            'comments' => ['new' => 0, 'existing' => 0, 'updated' => 0],
            'authors' => ['matched' => 0, 'fallback' => 0, 'byMap' => 0, 'byEmail' => 0, 'byName' => 0], 'fallbackNames' => [],
            'truncated' => 0, 'skipped' => null,
        ];
        if ($groups === []) {
            // Same rule as BoardService: with no project group the board is unavailable.
            $res['skipped'] = 'collective has no proj-* group; the board is unavailable';
            return $res;
        }
        if (!$this->collectiveExists($cid)) {
            $res['skipped'] = 'collective does not exist';
            return $res;
        }

        $ledger = $this->loadLedger($cid);
        $writing = !$dryRun;
        if ($writing) {
            $this->db->beginTransaction();
        }
        try {
            foreach ($bundle['messages'] as $m) {
                $this->importMessage($m, $cid, $groups, $fallbackUid, $update, $batch, $writing, $ledger, $res);
            }
            if ($writing) {
                $this->db->commit();
            }
        } catch (\Throwable $e) {
            if ($writing) {
                $this->db->rollBack();
            }
            throw $e;
        }
        $res['fallbackNames'] = array_values(array_unique($res['fallbackNames']));
        sort($res['fallbackNames']);
        return $res;
    }

    /**
     * Remove exactly the rows a previous import created.
     *
     * @param list<int>|null $collectives restrict to these collectives; null = every imported item
     * @return array<string, mixed>
     */
    public function rollback(?array $collectives, bool $dryRun, bool $includeNativeComments): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('bc_kind', 'nc_id', 'announcement_id')->from(self::LEDGER);
        if ($collectives !== null) {
            $qb->where($qb->expr()->in('collective_id', $qb->createNamedParameter($collectives, IQueryBuilder::PARAM_INT_ARRAY)));
        }
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();

        $annIds = [];
        $commentIds = [];
        $commentOwner = [];
        foreach ($rows as $row) {
            if ($row['bc_kind'] === 'message') {
                $annIds[] = (int)$row['nc_id'];
            } else {
                $commentIds[] = (int)$row['nc_id'];
                $commentOwner[(int)$row['nc_id']] = (int)$row['announcement_id'];
            }
        }
        // A post that gained real (non-imported) comments is kept unless told otherwise.
        $keep = [];
        $nativeComments = [];
        if ($annIds !== []) {
            foreach (array_chunk($annIds, 500) as $chunk) {
                $q = $this->db->getQueryBuilder();
                $q->select('id', 'object_id')->from('comments')
                    ->where($q->expr()->eq('object_type', $q->createNamedParameter('announcement')))
                    ->andWhere($q->expr()->in('object_id', $q->createNamedParameter(array_map('strval', $chunk), IQueryBuilder::PARAM_STR_ARRAY)));
                $cr = $q->executeQuery();
                while ($c = $cr->fetch()) {
                    if (!in_array((int)$c['id'], $commentIds, true)) {
                        $nativeComments[(int)$c['object_id']][] = (int)$c['id'];
                    }
                }
                $cr->closeCursor();
            }
            if (!$includeNativeComments) {
                $keep = array_keys($nativeComments);
            }
        }
        $dropAnn = array_values(array_diff($annIds, $keep));
        // Imported comments of a kept post stay with it.
        $dropComments = array_values(array_filter($commentIds, static fn(int $id): bool => !in_array($commentOwner[$id], $keep, true)));
        if ($includeNativeComments) {
            foreach ($nativeComments as $ids) {
                array_push($dropComments, ...$ids);
            }
        }

        $res = [
            'announcements' => count($dropAnn), 'comments' => count($dropComments),
            'keptBecauseNativeComments' => $keep, 'dryRun' => $dryRun,
        ];
        if ($dryRun) {
            return $res;
        }
        $this->db->beginTransaction();
        try {
            foreach (array_chunk($dropComments, 500) as $chunk) {
                $this->deleteIn('comments', 'id', $chunk);
            }
            foreach (array_chunk($dropAnn, 500) as $chunk) {
                $this->deleteIn('announcements_map', 'announcement_id', $chunk);
                $this->deleteIn('announcements', 'announcement_id', $chunk);
            }
            foreach (array_chunk($dropComments, 500) as $chunk) {
                $this->deleteLedger('comment', $chunk);
            }
            foreach (array_chunk($dropAnn, 500) as $chunk) {
                $this->deleteLedger('message', $chunk);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
        return $res;
    }

    // ---------------------------------------------------------------- internals

    /**
     * @param array<string, mixed> $m
     * @param list<string> $groups
     * @param array{message:array<string,int>, comment:array<string,int>} $ledger
     * @param array<string, mixed> $res
     */
    private function importMessage(array $m, int $cid, array $groups, string $fallbackUid, bool $update, string $batch, bool $writing, array &$ledger, array &$res): void {
        $bcId = (string)$m['bcId'];
        $author = $this->author($m['creator'] ?? [], $fallbackUid, $res);
        $subject = BoardImportPlanner::subject((string)$m['subject']);
        $markdown = BoardImportPlanner::body(BoardImportPlanner::withByline((string)$m['markdown'], (string)($m['creator']['name'] ?? ''), $author['fallback']));
        if (mb_strlen((string)$m['markdown']) > BoardImportPlanner::MESSAGE_MAX) {
            $res['truncated']++;
        }
        $time = (int)BoardImportPlanner::epoch($m['createdAt']);

        if (isset($ledger['message'][$bcId])) {
            $annId = $ledger['message'][$bcId];
            $res['messages']['existing']++;
            if ($update && $writing) {
                $this->updateAnnouncement($annId, $subject, $markdown);
                $res['messages']['updated']++;
            }
        } else {
            $res['messages']['new']++;
            $annId = 0;
            if ($writing) {
                $annId = $this->insertAnnouncement($author['uid'], $time, $subject, $markdown, $groups);
                $this->record('message', $bcId, $annId, $annId, $cid, $batch);
                $ledger['message'][$bcId] = $annId;
            }
        }

        foreach ($m['comments'] ?? [] as $c) {
            $cId = (string)$c['bcId'];
            $cAuthor = $this->author($c['creator'] ?? [], $fallbackUid, $res);
            $text = BoardImportPlanner::comment(BoardImportPlanner::withByline((string)$c['markdown'], (string)($c['creator']['name'] ?? ''), $cAuthor['fallback']));
            if (isset($ledger['comment'][$cId])) {
                $res['comments']['existing']++;
                if ($update && $writing) {
                    $this->updateComment($ledger['comment'][$cId], $text);
                    $res['comments']['updated']++;
                }
                continue;
            }
            $res['comments']['new']++;
            if ($writing && $annId > 0) {
                $id = $this->insertComment($annId, $cAuthor['uid'], (int)BoardImportPlanner::epoch($c['createdAt']), $text);
                $this->record('comment', $cId, $id, $annId, $cid, $batch);
                $ledger['comment'][$cId] = $id;
            }
        }
    }

    /** @return array{uid:string, fallback:bool, via:string} */
    private function author(array $creator, string $fallbackUid, array &$res): array {
        $this->indexes();
        $a = BoardImportPlanner::attribute($creator, $this->emailIndex, $this->nameIndex, $this->overrides, $fallbackUid);
        if ($a['fallback']) {
            $res['authors']['fallback']++;
            $res['fallbackNames'][] = (string)($creator['name'] ?? 'unknown') . ' #' . (string)($creator['bcId'] ?? '');
        } else {
            $res['authors']['matched']++;
            $res['authors']['by' . ucfirst($a['via'])]++;
        }
        return $a;
    }

    private function indexes(): void {
        if ($this->emailIndex !== null) {
            return;
        }
        $rows = [];
        $this->users->callForAllUsers(static function (IUser $u) use (&$rows): void {
            $rows[] = ['uid' => $u->getUID(), 'email' => $u->getEMailAddress(), 'name' => $u->getDisplayName()];
        });
        $this->emailIndex = BoardImportPlanner::buildEmailIndex($rows);
        $this->nameIndex = BoardImportPlanner::buildNameIndex($rows);
    }

    private function collectiveExists(int $cid): bool {
        $qb = $this->db->getQueryBuilder();
        $qb->select('id')->from('collectives')
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($cid, IQueryBuilder::PARAM_INT)));
        $r = $qb->executeQuery();
        $found = $r->fetchOne() !== false;
        $r->closeCursor();
        return $found;
    }

    /** @return array{message:array<string,int>, comment:array<string,int>} bcId => nc id, for every kind */
    private function loadLedger(int $cid): array {
        $out = ['message' => [], 'comment' => []];
        $qb = $this->db->getQueryBuilder();
        // Not scoped to $cid: a Basecamp id imported anywhere is imported, whatever the target.
        $qb->select('bc_kind', 'bc_id', 'nc_id')->from(self::LEDGER);
        $r = $qb->executeQuery();
        while ($row = $r->fetch()) {
            $out[$row['bc_kind']][(string)$row['bc_id']] = (int)$row['nc_id'];
        }
        $r->closeCursor();
        return $out;
    }

    /** @param list<string> $groups */
    private function insertAnnouncement(string $uid, int $time, string $subject, string $message, array $groups): int {
        $qb = $this->db->getQueryBuilder();
        $qb->insert('announcements')->values([
            'announcement_time' => $qb->createNamedParameter($time, IQueryBuilder::PARAM_INT),
            'announcement_user' => $qb->createNamedParameter($uid),
            'announcement_subject' => $qb->createNamedParameter($subject),
            'announcement_message' => $qb->createNamedParameter($message),
            'announcement_plain_message' => $qb->createNamedParameter($message),
            'allow_comments' => $qb->createNamedParameter(1, IQueryBuilder::PARAM_INT),
            'announcement_groups' => $qb->createNamedParameter(json_encode($groups, JSON_UNESCAPED_SLASHES)),
            // 0 = no activity, no notification, no email. And no NotificationQueueJob is added.
            'announcement_not_types' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
        ])->executeStatement();
        $id = (int)$qb->getLastInsertId();
        if ($id <= 0) {
            $id = (int)$this->db->lastInsertId('*PREFIX*announcements');
        }
        foreach ($groups as $gid) {
            $m = $this->db->getQueryBuilder();
            $m->insert('announcements_map')->values([
                'announcement_id' => $m->createNamedParameter($id, IQueryBuilder::PARAM_INT),
                'gid' => $m->createNamedParameter($gid),
            ])->executeStatement();
        }
        return $id;
    }

    private function updateAnnouncement(int $id, string $subject, string $message): void {
        $qb = $this->db->getQueryBuilder();
        $qb->update('announcements')
            ->set('announcement_subject', $qb->createNamedParameter($subject))
            ->set('announcement_message', $qb->createNamedParameter($message))
            ->set('announcement_plain_message', $qb->createNamedParameter($message))
            ->where($qb->expr()->eq('announcement_id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
            ->executeStatement();
    }

    private function insertComment(int $annId, string $uid, int $time, string $text): int {
        $when = (new \DateTime('@' . $time))->setTimezone(new \DateTimeZone('UTC'));
        $qb = $this->db->getQueryBuilder();
        $qb->insert('comments')->values([
            'parent_id' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
            'topmost_parent_id' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
            'children_count' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
            'actor_type' => $qb->createNamedParameter('users'),
            'actor_id' => $qb->createNamedParameter($uid),
            'message' => $qb->createNamedParameter($text),
            'verb' => $qb->createNamedParameter('comment'),
            'creation_timestamp' => $qb->createNamedParameter($when, IQueryBuilder::PARAM_DATETIME_MUTABLE),
            'object_type' => $qb->createNamedParameter('announcement'),
            'object_id' => $qb->createNamedParameter((string)$annId),
        ])->executeStatement();
        $id = (int)$qb->getLastInsertId();
        if ($id <= 0) {
            $id = (int)$this->db->lastInsertId('*PREFIX*comments');
        }
        return $id;
    }

    private function updateComment(int $id, string $text): void {
        $qb = $this->db->getQueryBuilder();
        $qb->update('comments')
            ->set('message', $qb->createNamedParameter($text))
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
            ->executeStatement();
    }

    private function record(string $kind, string $bcId, int $ncId, int $annId, int $cid, string $batch): void {
        $qb = $this->db->getQueryBuilder();
        $qb->insert(self::LEDGER)->values([
            'bc_kind' => $qb->createNamedParameter($kind),
            'bc_id' => $qb->createNamedParameter($bcId),
            'nc_id' => $qb->createNamedParameter($ncId, IQueryBuilder::PARAM_INT),
            'announcement_id' => $qb->createNamedParameter($annId, IQueryBuilder::PARAM_INT),
            'collective_id' => $qb->createNamedParameter($cid, IQueryBuilder::PARAM_INT),
            'batch' => $qb->createNamedParameter($batch),
            'created_at' => $qb->createNamedParameter(time(), IQueryBuilder::PARAM_INT),
        ])->executeStatement();
    }

    /** @param list<int> $ids */
    private function deleteIn(string $table, string $col, array $ids): void {
        if ($ids === []) {
            return;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->delete($table)->where($qb->expr()->in($col, $qb->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)))->executeStatement();
    }

    /** @param list<int> $ncIds */
    private function deleteLedger(string $kind, array $ncIds): void {
        if ($ncIds === []) {
            return;
        }
        $qb = $this->db->getQueryBuilder();
        $qb->delete(self::LEDGER)
            ->where($qb->expr()->eq('bc_kind', $qb->createNamedParameter($kind)))
            ->andWhere($qb->expr()->in('nc_id', $qb->createNamedParameter($ncIds, IQueryBuilder::PARAM_INT_ARRAY)))
            ->executeStatement();
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/** Pure rules for member column customisation (no Nextcloud imports; unit-tested). */
final class ColumnPolicy {
    /** deck_stacks.title is varchar(100). */
    public const TITLE_MAX = 100;

    public static function cleanTitle(string $title): string {
        $t = trim(preg_replace('/\s+/u', ' ', $title) ?? '');
        if ($t === '') {
            throw new BoardException('title_required', 400);
        }
        if (mb_strlen($t) > self::TITLE_MAX) {
            throw new BoardException('title_too_long', 400);
        }
        return $t;
    }

    /**
     * The stack must be a live stack of the project's own board. Anything else,
     * including a stack of another board the caller can reach, is a 404.
     *
     * @param array{board_id:int|string, deleted_at?:int|string}|null $stack
     */
    public static function assertStackInBoard(?array $stack, ?int $boardId): void {
        if ($stack === null || $boardId === null
            || (int)$stack['board_id'] !== $boardId
            || (int)($stack['deleted_at'] ?? 0) !== 0) {
            throw new BoardException('not_found', 404);
        }
    }

    /**
     * New 0..n-1 order for every column after moving $stackId to $toIndex.
     *
     * @param list<int> $orderedIds live stack ids in display order
     * @return array<int,int> stack id => order
     */
    public static function planReorder(array $orderedIds, int $stackId, int $toIndex): array {
        $from = array_search($stackId, $orderedIds, true);
        if ($from === false) {
            throw new BoardException('not_found', 404);
        }
        array_splice($orderedIds, (int)$from, 1);
        array_splice($orderedIds, max(0, min($toIndex, count($orderedIds))), 0, [$stackId]);
        return array_flip($orderedIds);
    }

    /**
     * Validate a delete request and return [disposition, targetStackId|null].
     *
     * @param list<int> $liveIds live stack ids on the board
     * @return array{0:string, 1:?int}
     */
    public static function planDelete(array $liveIds, int $stackId, string $disposition, ?int $targetStackId): array {
        if (!in_array($stackId, $liveIds, true)) {
            throw new BoardException('not_found', 404);
        }
        if (count($liveIds) <= 1) {
            throw new BoardException('last_column', 409);
        }
        if ($disposition === 'archive') {
            return ['archive', null];
        }
        if ($disposition !== 'move') {
            throw new BoardException('bad_disposition', 400);
        }
        if ($targetStackId === null || $targetStackId === $stackId || !in_array($targetStackId, $liveIds, true)) {
            throw new BoardException('bad_target', 400);
        }
        return ['move', $targetStackId];
    }
}

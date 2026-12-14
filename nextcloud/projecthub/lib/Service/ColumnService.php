<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * Member column customisation (rename / add / reorder / delete) on the
 * project's Deck board.
 *
 * Why not Deck's StackService: it authorises with PERMISSION_MANAGE against the
 * session user, and project groups deliberately do not hold MANAGE (it would
 * also allow renaming/deleting the board, editing its ACL and labels). We do
 * the authorisation ourselves (project membership plus "this stack belongs to
 * this project's board", resolved server-side) and then write through Deck's
 * public mappers (StackMapper, CardMapper), the same calls StackService makes.
 * No impersonation, no session switch. Behaviour mirrors Deck 1.18.x: new stack
 * = insert, delete = soft delete (deleted_at), reorder = rewrite `order`.
 * Card operations in the UI still go through Deck's REST API as the user.
 *
 * Callers must have passed ProjectAccessService::requireMember() already.
 */
class ColumnService {
    private const STACK_MAPPER = 'OCA\\Deck\\Db\\StackMapper';
    private const CARD_MAPPER = 'OCA\\Deck\\Db\\CardMapper';
    private const STACK = 'OCA\\Deck\\Db\\Stack';
    private const CHANGE_HELPER = 'OCA\\Deck\\Db\\ChangeHelper';
    private const BOARD_EVENT = 'OCA\\Deck\\Event\\BoardUpdatedEvent';

    public function __construct(
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
    ) {
    }

    /** @param array{id:int, name:string} $c */
    public function create(string $uid, array $c, string $title): array {
        $title = ColumnPolicy::cleanTitle($title);
        $boardId = $this->boardId($c);
        $mapper = $this->stackMapper();
        $live = $this->live($mapper, $boardId);
        $cls = self::STACK;
        $stack = new $cls();
        $stack->setTitle($title);
        $stack->setBoardId($boardId);
        $stack->setOrder($live === [] ? 0 : max(array_map(fn($s) => (int)$s->getOrder(), $live)) + 1);
        $stack = $mapper->insert($stack);
        $this->changed($boardId, [(int)$stack->getId()]);
        $this->audit($uid, 'column.create', $boardId, (int)$stack->getId(), null, $title);
        return ['id' => (int)$stack->getId(), 'title' => $title, 'order' => (int)$stack->getOrder()];
    }

    public function rename(string $uid, array $c, int $stackId, string $title): array {
        $title = ColumnPolicy::cleanTitle($title);
        $boardId = $this->boardId($c);
        $mapper = $this->stackMapper();
        $stack = $this->owned($mapper, $stackId, $boardId);
        $old = (string)$stack->getTitle();
        $stack->setTitle($title);
        $mapper->update($stack);
        $this->changed($boardId, [$stackId]);
        $this->audit($uid, 'column.rename', $boardId, $stackId, $old, $title);
        return ['id' => $stackId, 'title' => $title];
    }

    /** @return list<array{id:int, order:int}> */
    public function reorder(string $uid, array $c, int $stackId, int $index): array {
        $boardId = $this->boardId($c);
        $mapper = $this->stackMapper();
        $this->owned($mapper, $stackId, $boardId);
        $live = $this->live($mapper, $boardId);
        $before = array_map(fn($s) => (int)$s->getId(), $live);
        $plan = ColumnPolicy::planReorder($before, $stackId, $index);
        $out = [];
        foreach ($live as $s) {
            $order = $plan[(int)$s->getId()];
            if ((int)$s->getOrder() !== $order) {
                $s->setOrder($order);
                $mapper->update($s);
            }
            $out[] = ['id' => (int)$s->getId(), 'order' => $order];
        }
        $this->changed($boardId, $before);
        $this->audit($uid, 'column.reorder', $boardId, $stackId, implode(',', $before), implode(',', array_keys($plan)));
        return $out;
    }

    /** @return array{id:int, moved:int, archived:int} */
    public function delete(string $uid, array $c, int $stackId, string $disposition, ?int $targetStackId): array {
        $boardId = $this->boardId($c);
        $mapper = $this->stackMapper();
        $stack = $this->owned($mapper, $stackId, $boardId);
        $liveIds = array_map(fn($s) => (int)$s->getId(), $this->live($mapper, $boardId));
        [$mode, $target] = ColumnPolicy::planDelete($liveIds, $stackId, $disposition, $targetStackId);

        $cards = Server::get(self::CARD_MAPPER);
        $moved = $archived = 0;
        $next = 0;
        if ($mode === 'move') {
            foreach ($cards->findAll($target) as $existing) {
                $next = max($next, (int)$existing->getOrder() + 1);
            }
        }
        foreach ($cards->findAll($stackId) as $card) {
            if ($mode === 'move') {
                $card->setStackId($target);
                $card->setOrder($next++);
                $moved++;
            } else {
                $card->setArchived(true);
                $archived++;
            }
            $cards->update($card);
        }
        $old = (string)$stack->getTitle();
        $stack->setDeletedAt(time());
        $mapper->update($stack);
        $this->changed($boardId, array_values(array_filter([$stackId, $target])));
        $this->audit($uid, 'column.delete', $boardId, $stackId, $old,
            $mode === 'move' ? "moved {$moved} cards to stack {$target}" : "archived {$archived} cards");
        return ['id' => $stackId, 'moved' => $moved, 'archived' => $archived];
    }

    /**
     * Writing through the mappers skips what Deck's StackService does after a
     * change: bump the ETag/lastModified markers (so Deck's clients and API reads
     * don't get stale 304s) and tell live sessions. Best effort; the write itself
     * has already succeeded.
     *
     * @param list<int> $stackIds
     */
    private function changed(int $boardId, array $stackIds): void {
        try {
            $helper = Server::get(self::CHANGE_HELPER);
            foreach ($stackIds as $sid) {
                $helper->stackChanged($sid);
            }
            $helper->boardChanged($boardId);
            if (class_exists(self::BOARD_EVENT)) {
                $cls = self::BOARD_EVENT;
                Server::get(\OCP\EventDispatcher\IEventDispatcher::class)->dispatchTyped(new $cls($boardId));
            }
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: could not mark Deck board changed: ' . $e->getMessage(), ['exception' => $e]);
        }
    }

    private function boardId(array $c): int {
        $id = $this->resolver->deckBoardId($c);
        if ($id === null) {
            throw new BoardException('no_board', 404);
        }
        return $id;
    }

    private function stackMapper(): object {
        if (!class_exists(self::STACK_MAPPER)) {
            throw new BoardException('deck_unavailable', 503);
        }
        return Server::get(self::STACK_MAPPER);
    }

    /** The stack, only if it is a live stack of this project's board; otherwise 404. */
    private function owned(object $mapper, int $stackId, int $boardId): object {
        try {
            $stack = $mapper->find($stackId);
        } catch (\Throwable) {
            throw new BoardException('not_found', 404);
        }
        ColumnPolicy::assertStackInBoard(
            ['board_id' => (int)$stack->getBoardId(), 'deleted_at' => (int)$stack->getDeletedAt()],
            $boardId,
        );
        return $stack;
    }

    /** @return list<object> live stacks in display order */
    private function live(object $mapper, int $boardId): array {
        $stacks = array_values(array_filter(
            $mapper->findAll($boardId),
            fn($s) => (int)$s->getDeletedAt() === 0,
        ));
        usort($stacks, fn($a, $b) => [(int)$a->getOrder(), (int)$a->getId()] <=> [(int)$b->getOrder(), (int)$b->getId()]);
        return $stacks;
    }

    private function audit(string $uid, string $op, int $boardId, int $stackId, ?string $old, ?string $new): void {
        // warning, not info: prod runs loglevel 2, so info would never reach the log.
        $this->logger->warning('projecthub: ' . $op, [
            'uid' => $uid, 'board' => $boardId, 'stack' => $stackId, 'old' => $old, 'new' => $new,
        ]);
    }
}

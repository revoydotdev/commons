<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure mapping from a Deck board's stacks and cards to the hill chart payload.
 * No Nextcloud dependencies, so tests run it under plain PHP.
 *
 * Stack order cannot be used: commons-project-create.sh creates every stack with
 * order 0 and is_done_column is false on prod. The phase comes from the stack
 * TITLE (case-insensitive, trimmed). The chart is available only when all four
 * titles exist on the board; a partial set would silently drop cards.
 */
final class HillMapper {

    public const PHASES = ['uphill', 'crest', 'downhill', 'done'];

    /** Dots sent per phase; counts always carry the true number. */
    public const CARD_CAP = 60;

    public static function phase(string $stackTitle): ?string {
        $t = strtolower(trim($stackTitle));
        return in_array($t, self::PHASES, true) ? $t : null;
    }

    /**
     * @param list<string> $stackTitles every live stack title on the board
     */
    public static function isAvailable(array $stackTitles): bool {
        $found = [];
        foreach ($stackTitles as $title) {
            $p = self::phase((string)$title);
            if ($p !== null) {
                $found[$p] = true;
            }
        }
        return count($found) === count(self::PHASES);
    }

    /**
     * @param list<string> $stackTitles
     * @param list<array{id:int|string, title:string, order:int|string, duedate:?string, stack:string}> $cards
     * @param callable(int):string $cardUrl
     * @return array{available:bool, phases?:array, counts?:array}
     */
    public static function build(array $stackTitles, array $cards, callable $cardUrl): array {
        if (!self::isAvailable($stackTitles)) {
            return ['available' => false];
        }
        usort($cards, static function (array $a, array $b): int {
            $oa = (int)($a['order'] ?? 0);
            $ob = (int)($b['order'] ?? 0);
            return $oa !== $ob ? $oa <=> $ob : (int)$a['id'] <=> (int)$b['id'];
        });

        $phases = ['uphill' => [], 'crest' => [], 'downhill' => []];
        $counts = ['uphill' => 0, 'crest' => 0, 'downhill' => 0, 'done' => 0];
        foreach ($cards as $card) {
            $phase = self::phase((string)$card['stack']);
            if ($phase === null) {
                continue;
            }
            $counts[$phase]++;
            if ($phase === 'done') {
                continue;
            }
            // rank 0 = top of the stack = nearest the crest
            $rank = count($phases[$phase]);
            if ($rank >= self::CARD_CAP) {
                continue;
            }
            $phases[$phase][] = [
                'id' => (int)$card['id'],
                'title' => (string)$card['title'],
                'due' => $card['duedate'] ?? null,
                'rank' => $rank,
                'url' => $cardUrl((int)$card['id']),
            ];
        }
        // rank must be the position among ALL cards of the stack, which equals
        // the index here because the cap only drops the tail.
        return [
            'available' => true,
            'phases' => $phases + ['done' => ['count' => $counts['done']]],
            'counts' => $counts,
        ];
    }
}

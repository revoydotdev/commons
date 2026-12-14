<?php
// Runs the pure (Nextcloud-free) logic classes and prints the results as JSON.
// Driven by tests/board-logic.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/HillMapper.php';
require __DIR__ . '/../../lib/Service/BoardPolicy.php';
require __DIR__ . '/../../lib/Service/ActivityService.php';
require __DIR__ . '/../../lib/Service/BoardException.php';
require __DIR__ . '/../../lib/Service/ColumnPolicy.php';

use OCA\ProjectHub\Service\ActivityService;
use OCA\ProjectHub\Service\BoardPolicy;
use OCA\ProjectHub\Service\BoardException;
use OCA\ProjectHub\Service\ColumnPolicy;
use OCA\ProjectHub\Service\HillMapper;

$thrown = static function (callable $f): ?array {
    try {
        $f();
        return null;
    } catch (BoardException $e) {
        return [$e->errorCode, $e->status];
    }
};

$url = static fn(int $id): string => '/card/' . $id;
$stacks = ['Uphill', 'crest ', 'DOWNHILL', 'Done', 'Backlog'];
$card = static fn(int $id, string $stack, int $order = 0): array =>
    ['id' => $id, 'title' => 'c' . $id, 'order' => $order, 'duedate' => null, 'stack' => $stack];

$many = [];
for ($i = 1; $i <= 65; $i++) {
    $many[] = $card($i, 'Uphill', $i);
}

$out = [
    'phase' => array_map([HillMapper::class, 'phase'], ['Uphill', ' crest ', 'DownHill', 'done', 'Long-term', '']),
    'availableFull' => HillMapper::isAvailable($stacks),
    'availablePartial' => HillMapper::isAvailable(['Uphill', 'Crest', 'Done']),
    'availableLegacy' => HillMapper::isAvailable(['Long-term', 'Short-term', 'Currently doing', 'Done']),
    'unavailable' => HillMapper::build(['Long-term', 'Done'], [$card(1, 'Done')], $url),
    'built' => HillMapper::build($stacks, [
        $card(5, 'Uphill', 2), $card(4, 'Uphill', 1), $card(6, 'Uphill', 1),
        $card(7, 'Crest'), $card(8, 'Downhill'), $card(9, 'Done'), $card(10, 'Done'), $card(11, 'Backlog'),
    ], $url),
    'capped' => (static function () use ($stacks, $many, $url) {
        $b = HillMapper::build($stacks, $many, $url);
        return ['shown' => count($b['phases']['uphill']), 'count' => $b['counts']['uphill'], 'lastRank' => end($b['phases']['uphill'])['rank']];
    })(),

    // Group scoping: an AC admin who is not in a project group gets nothing.
    'adminNotMember' => BoardPolicy::readableGroups(['proj-demo'], ['admin', 'site-admins', 'everyone']),
    'member' => BoardPolicy::readableGroups(['proj-demo', 'proj-other'], ['proj-demo', 'site-members']),
    'everyoneNeverReadable' => BoardPolicy::readableGroups(['everyone', 'proj-demo'], ['everyone']),
    'noGroups' => BoardPolicy::readableGroups([], ['proj-demo']),
    'contributorTiers' => [
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo']),
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo', 'tier-active-other']),
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo', 'tier-active-demo']),
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo'], true),
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo', 'legacy-superadmin']),
        BoardPolicy::canContribute(['proj-demo'], ['proj-demo'], false, false),
    ],

    // Comment notification recipients.
    'recipients' => BoardPolicy::recipients('alice', ['bob', 'alice', 'carol', 'bob', ''], 'bob'),
    'recipientsAuthorComments' => BoardPolicy::recipients('alice', ['bob'], 'alice'),
    'recipientsFirst' => BoardPolicy::recipients('alice', [], 'bob'),
    'recipientsSelfOnly' => BoardPolicy::recipients('alice', ['alice'], 'alice'),

    'notTypes' => BoardPolicy::notificationTypes(),
    'validate' => [
        BoardPolicy::validatePost('', 'x'),
        BoardPolicy::validatePost(str_repeat('a', 513), ''),
        BoardPolicy::validatePost('ok', str_repeat('a', 20001)),
        BoardPolicy::validatePost('ok', 'fine'),
        BoardPolicy::validateComment(''),
        BoardPolicy::validateComment(str_repeat('a', 1001)),
        BoardPolicy::validateComment('hi'),
        BoardPolicy::validateComment(str_repeat('a', 1000)),
        BoardPolicy::validateComment(str_repeat('a', 984), "\n\n(sent by email)"),
        BoardPolicy::validateComment(str_repeat('a', 983), "\n\n(sent by email)"),
        BoardPolicy::validateComment('', 'x'),
    ],
    'clean' => BoardPolicy::clean("  a\r\nb\x00\x07c \n"),
    'excerpt' => BoardPolicy::excerpt(str_repeat('word ', 80)),
    'excerptPlain' => BoardPolicy::excerpt("Hello 5 * 3 snake_case_name #1 done"),
    'excerptMd' => BoardPolicy::excerpt("# Plan\n\n- **Ship** the *beta* with `code` and ~~old~~ text\n> quoted [docs](https://x.y/z) ![pic](https://x/p.png) <https://a.b>"),

    // Activity path filter for the group folder feed.
    'folder' => [
        'docxNew' => ActivityService::classifyFolderActivity('file_created', 'Documents/Plan.docx'),
        'xlsxEdit' => ActivityService::classifyFolderActivity('file_changed', 'Budget.XLSX'),
        'md' => ActivityService::classifyFolderActivity('file_changed', 'notes/a.md'),
        'dir' => ActivityService::classifyFolderActivity('file_created', 'Documents'),
        'hidden' => ActivityService::classifyFolderActivity('file_changed', '.attachments/x.docx'),
        'hiddenFile' => ActivityService::classifyFolderActivity('file_changed', 'a/.hidden.docx'),
        'media' => ActivityService::classifyFolderActivity('file_created', 'Recordings/ep1.wav'),
        'deleted' => ActivityService::classifyFolderActivity('file_deleted', 'a.docx'),
        'empty' => ActivityService::classifyFolderActivity('file_changed', ''),
    ],
    'coalesce' => array_map(
        static fn(array $i): int => $i['ts'],
        ActivityService::coalesce([
            ['ts' => 1000, 'actor' => 'a', 'summary' => 'edited X'],
            ['ts' => 900, 'actor' => 'a', 'summary' => 'edited X'],
            ['ts' => 800, 'actor' => 'b', 'summary' => 'edited X'],
            ['ts' => 100, 'actor' => 'a', 'summary' => 'edited X'],
        ])
    ),
    'readable' => (static function () {
        $asked = [];
        $rows = [
            ['object_id' => 10, 'path' => 'files/Docs/Plan.docx', 'type' => 'file_changed'],
            ['object_id' => 11, 'path' => 'files/Board Only/Salaries.xlsx', 'type' => 'file_changed'], // ACL-restricted for the caller
            ['object_id' => 10, 'path' => 'files/Docs/Plan.docx', 'type' => 'file_created'],
        ];
        $kept = ActivityService::readableRows($rows, 'files/', static function (int $id) use (&$asked): bool {
            $asked[] = $id;
            return $id !== 11;
        });
        return ['rels' => array_column($kept, 'rel'), 'asked' => $asked];
    })(),
    'columns' => [
        'title' => ColumnPolicy::cleanTitle("  In   review "),
        'empty' => $thrown(fn() => ColumnPolicy::cleanTitle("   ")),
        'long' => $thrown(fn() => ColumnPolicy::cleanTitle(str_repeat('x', 101))),
        'max' => mb_strlen(ColumnPolicy::cleanTitle(str_repeat('x', 100))),
        'ownBoard' => $thrown(fn() => ColumnPolicy::assertStackInBoard(['board_id' => 5, 'deleted_at' => 0], 5)),
        'otherBoard' => $thrown(fn() => ColumnPolicy::assertStackInBoard(['board_id' => 6, 'deleted_at' => 0], 5)),
        'missing' => $thrown(fn() => ColumnPolicy::assertStackInBoard(null, 5)),
        'noBoard' => $thrown(fn() => ColumnPolicy::assertStackInBoard(['board_id' => 5], null)),
        'deletedStack' => $thrown(fn() => ColumnPolicy::assertStackInBoard(['board_id' => 5, 'deleted_at' => 99], 5)),
        'reorder' => ColumnPolicy::planReorder([1, 2, 3], 3, 0),
        'reorderClamp' => ColumnPolicy::planReorder([1, 2, 3], 1, 99),
        'reorderUnknown' => $thrown(fn() => ColumnPolicy::planReorder([1, 2], 9, 0)),
        'delMove' => ColumnPolicy::planDelete([1, 2, 3], 2, 'move', 3),
        'delArchive' => ColumnPolicy::planDelete([1, 2], 2, 'archive', null),
        'delLast' => $thrown(fn() => ColumnPolicy::planDelete([1], 1, 'archive', null)),
        'delSelf' => $thrown(fn() => ColumnPolicy::planDelete([1, 2], 2, 'move', 2)),
        'delForeignTarget' => $thrown(fn() => ColumnPolicy::planDelete([1, 2], 2, 'move', 77)),
        'delNoTarget' => $thrown(fn() => ColumnPolicy::planDelete([1, 2], 2, 'move', null)),
        'delBadMode' => $thrown(fn() => ColumnPolicy::planDelete([1, 2], 2, 'nuke', null)),
        'delUnknownStack' => $thrown(fn() => ColumnPolicy::planDelete([1, 2], 9, 'archive', null)),
    ],
];

echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";

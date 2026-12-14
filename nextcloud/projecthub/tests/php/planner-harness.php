<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/Service/UploadsMigrationPlanner.php';
use OCA\ProjectHub\Service\UploadsMigrationPlanner as P;
$i = fn(string $n, int $id, bool $d = false) => ['name' => $n, 'isDir' => $d, 'fileId' => $id];
$items = [$i('a.txt', 11), $i('Old stuff', 12, true), $i('Docs', 13, true), $i('Uploads', 14, true), $i('.attachments', 15, true)];
echo json_encode([
    'basic' => P::plan($items, []),
    'conflict' => P::plan([$i('a.txt', 1), $i('b.txt', 2)], ['a.txt']),
    'extraSkip' => P::plan([$i('keep.txt', 1)], [], ['keep.txt']),
    'caseSensitive' => P::plan([$i('A.txt', 1)], ['a.txt']),
]);

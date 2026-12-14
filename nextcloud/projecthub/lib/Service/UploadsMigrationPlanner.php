<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Pure planning for the one-time "loose root items go into Uploads/" migration.
 * No Nextcloud types, so it is unit-tested directly.
 */
final class UploadsMigrationPlanner {

    public const KEEP = ['Docs', 'Uploads'];

    /**
     * @param list<array{name:string, isDir:bool, fileId:int}> $rootItems items at the group folder root
     * @param list<string> $uploadsNames names already inside Uploads/
     * @param list<string> $extraSkip additional names to leave alone
     * @return list<array{name:string, isDir:bool, fileId:int, action:string, reason:string}>
     *         action is "move", "conflict" or "skip"
     */
    public static function plan(array $rootItems, array $uploadsNames, array $extraSkip = []): array {
        $taken = array_flip($uploadsNames);
        $skip = array_flip(array_merge(self::KEEP, $extraSkip));
        $out = [];
        foreach ($rootItems as $item) {
            $name = $item['name'];
            if (isset($skip[$name])) {
                $out[] = $item + ['action' => 'skip', 'reason' => 'reserved or excluded'];
            } elseif (str_starts_with($name, '.')) {
                $out[] = $item + ['action' => 'skip', 'reason' => 'hidden'];
            } elseif (isset($taken[$name])) {
                $out[] = $item + ['action' => 'conflict', 'reason' => 'Uploads/' . $name . ' already exists'];
            } else {
                $out[] = $item + ['action' => 'move', 'reason' => ''];
            }
        }
        return $out;
    }
}

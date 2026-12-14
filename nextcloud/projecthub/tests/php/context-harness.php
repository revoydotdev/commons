<?php
// Pure ResourceResolver::bucketGroupRows and ContextService::candidates/calendarBases as JSON.
// Driven by tests/context-candidates.test.mjs.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require_once __DIR__ . '/../../lib/Service/ResourceResolver.php';
require_once __DIR__ . '/../../lib/Service/ContextService.php';

use OCA\ProjectHub\Service\ContextService as X;
use OCA\ProjectHub\Service\GlobalAdmins as G;
use OCA\ProjectHub\Service\ResourceResolver as R;

// What groupsFor() builds from one id's rows (copy of its loop body).
$groupsForLoop = static function (array $rows): array {
    $groups = [];
    foreach ($rows as $row) {
        $gid = (string)$row['user_id'];
        if ($gid !== '' && !in_array($gid, R::IGNORED_GROUPS, true)) {
            $groups[] = $gid;
        }
    }
    return G::projectScope($groups);
};

$rows = [
    ['id' => 1, 'user_id' => 'proj-alpha'],
    ['id' => 1, 'user_id' => 'site-admins'],
    ['id' => 1, 'user_id' => 'org-admins'],
    ['id' => 1, 'user_id' => 'tier-active-alpha'],
    ['id' => 2, 'user_id' => 'org-admins'],
    ['id' => 2, 'user_id' => 'legacy-superadmin'],
    ['id' => 3, 'user_id' => ''],
    ['id' => 3, 'user_id' => 'lldap_admin'],
    ['id' => 9, 'user_id' => 'proj-stray'],
];
$bucket = R::bucketGroupRows($rows, [1, 2, 3, 4]);
$perId = [];
foreach ([1, 2, 3, 4] as $id) {
    $perId[$id] = $groupsForLoop(array_values(array_filter($rows, static fn($r) => $r['id'] === $id)));
}

$cs = [
    ['id' => 1, 'name' => 'Alpha'],
    ['id' => 2, 'name' => 'Beta Hub'],
    ['id' => 3, 'name' => 'Gamma'],
    ['id' => 4, 'name' => 'Delta'],
    ['id' => 5, 'name' => 'Basecamp Backup'],
];
$ids = static fn(array $l): array => array_map(static fn($c) => $c['id'], $l);
$groups = [1 => ['proj-alpha'], 2 => ['proj-beta'], 3 => ['proj-gamma'], 4 => [], 5 => ['org-admins']];

$spreed = static fn(array $t, array $pins = []) => $ids(X::candidates('spreed', $cs, $groups, $pins, $t + ['ref' => 'tok', 'groups' => [], 'title' => null]));
$deck = static fn(array $t, array $pins = []) => $ids(X::candidates('deck', $cs, $groups, $pins, $t + ['ref' => '7', 'groups' => [], 'title' => null]));
$cal = static fn(array $t, array $pins = [], string $ref = 'beta_uri') => $ids(X::candidates('calendar', $cs, $groups, $pins, $t + ['ref' => $ref, 'groups' => [], 'title' => null]));

echo json_encode([
    'bucket' => $bucket,
    'perId' => $perId,
    'spreed' => [
        'pin' => $spreed([], [3 => 'tok']),
        'pinOther' => $spreed([], [3 => 'other']),
        'groups' => $spreed(['groups' => ['proj-beta', 'x']]),
        'orderPreserved' => $spreed(['groups' => ['proj-gamma', 'proj-alpha']]),
        'exactTitle' => $spreed(['title' => 'Delta – Chat']),
        'fuzzyTitle' => $spreed(['title' => 'delta chat']),
        'bareNameNoMatch' => $spreed(['title' => 'Delta']),
        'none' => $spreed(['groups' => ['proj-nope'], 'title' => 'Other room']),
        'adminOnlyGroupsStillCandidate' => $spreed(['groups' => ['org-admins']]),
    ],
    'deck' => [
        'pin' => $deck([], [2 => 7]),
        'pinStr' => $deck([], [2 => '7']),
        'groups' => $deck(['groups' => ['proj-alpha']]),
        'exactTitle' => $deck(['title' => 'Gamma']),
        'fuzzyTitle' => $deck(['title' => 'beta-hub']),
        'chatTitleNoMatch' => $deck(['title' => 'Delta – Chat']),
        'inactiveBoard' => $deck([], [1 => 8]),
    ],
    'calendar' => [
        'pin' => $cal([], [2 => 'beta_uri']),
        'pinSharedCopy' => $cal([], [2 => 'beta_uri'], 'beta_uri_shared_by_bob'),
        'pinOther' => $cal([], [2 => 'beta_uri'], 'zzz'),
        'groups' => $cal(['groups' => ['proj-gamma']]),
        'noTitleFallback' => $cal(['title' => 'Delta']),
    ],
    'bases' => [
        X::calendarBases('plain'),
        X::calendarBases('cal_shared_by_bob'),
        X::calendarBases('a_shared_by_b_shared_by_c'),
    ],
]);

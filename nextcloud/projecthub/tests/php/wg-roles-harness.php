<?php
declare(strict_types=1);
require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';
use OCA\ProjectHub\Service\WorkingGroupRolePolicy as P;

$proj = 'proj-demo';
echo json_encode([
    'chairGroup' => [P::chairGroup('proj-podcast-working-group'), P::chairGroup('legacy-superadmin'), P::chairGroup('site-admins'), P::chairGroup(null), P::chairGroup('proj-Bad')],
    'activeGroup' => [P::activeGroup($proj), P::activeGroup('legacy-superadmin'), P::activeGroup(null)],
    'chair' => [P::can('chair', 'add_members'), P::can('chair', 'start_call'), P::can('chair', 'upload')],
    'active' => [P::can('active', 'add_members'), P::can('active', 'start_call')],
    'unknown' => [P::can('nobody', 'add_members'), P::can('chair', 'delete')],
    'perms' => [P::folderPermissions('chair'), P::folderPermissions('active'), P::folderPermissions('nobody')],
    'chairActiveEqual' => P::folderPermissions('chair') === P::folderPermissions('active'),
    'activeMaySharePerm' => (P::folderPermissions('active') & P::PERM_SHARE) !== 0,
    'effectiveChair' => [
        P::isEffectiveChair([$proj, 'chair-demo', 'tier-active-demo'], $proj),
        P::isEffectiveChair([$proj, 'chair-demo'], $proj),
        P::isEffectiveChair(['chair-demo', 'tier-active-demo'], $proj),
        P::isEffectiveChair([$proj, 'chair-other', 'tier-active-demo'], $proj),
        P::isEffectiveChair([$proj, 'chair-demo', 'tier-active-demo'], null),
    ],
    'tiers' => [
        P::tierFor(true, [], $proj),
        P::tierFor(false, ['legacy-superadmin'], $proj),
        P::tierFor(false, [$proj, 'chair-demo', 'tier-active-demo'], $proj),
        P::tierFor(false, [$proj, 'chair-demo'], $proj),
        P::tierFor(false, [$proj, 'tier-active-demo'], $proj),
        P::tierFor(false, [$proj, 'tier-active-other'], $proj),
        P::tierFor(false, [$proj], $proj),
        P::tierFor(false, [], null),
    ],
]);

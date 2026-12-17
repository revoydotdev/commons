<?php
// Pure GlobalAdmins logic as JSON. Driven by tests/global-admins.test.mjs.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require_once __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';

use OCA\ProjectHub\Service\GlobalAdmins as G;
use OCA\ProjectHub\Service\WorkingGroupRolePolicy as W;

// A deployment whose admin group is itself a project group (proj-<slug>) keeps a chair group for it.
G::configure('proj-staff');
$adminChair = W::chairGroup('proj-staff');
G::configure('');

echo json_encode([
    'isMember' => [G::isMember(['org-admins']), G::isMember(['legacy-superadmin']), G::isMember(['site-admins', 'proj-x']), G::isMember([])],
    'scope' => [
        'project' => G::projectScope(['org-admins', 'legacy-superadmin', 'proj-board', 'tier-active-board']),
        'admin' => G::projectScope(['org-admins', 'legacy-superadmin']),
        'legacyOnly' => G::projectScope(['legacy-superadmin', 'proj-x']),
    ],
    'pick' => [
        G::pickProjectGroup(['org-admins', 'legacy-superadmin', 'proj-zeta', 'proj-alpha']),
        G::pickProjectGroup(['legacy-superadmin', 'org-admins']),
        G::pickProjectGroup(['legacy-superadmin']),
        G::pickProjectGroup(['site-admins']),
    ],
    'tier' => [
        W::tierFor(false, ['org-admins'], 'proj-board'),
        W::tierFor(false, ['legacy-superadmin'], 'proj-board'),
        W::memberTier(['org-admins', 'proj-board', 'tier-active-board'], 'proj-board'),
        $adminChair,
        W::chairGroup('legacy-superadmin'),
    ],
]);

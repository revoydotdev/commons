<?php
// Runs the pure (Nextcloud-free) ActiveContactsPolicy and prints the results as JSON.
// Driven by tests/active-contacts.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';
require __DIR__ . '/../../lib/Service/ActiveContactsPolicy.php';

use OCA\ProjectHub\Service\ActiveContactsPolicy as P;

$members = [
    ['uid' => 'zizi', 'displayName' => 'Zizi Ex', 'email' => 'zizi@example.org'],
    ['uid' => 'ana.b', 'displayName' => 'Ana, B; C\\D', 'email' => 'not-an-email'],
    ['uid' => 'nomail', 'displayName' => '', 'email' => null],
];
$cards = P::desiredCards($members);

$existingSame = $cards;
$existingDrift = $cards;
$existingDrift['ph-zizi.vcf'] = 'OLD';
unset($existingDrift['ph-nomail.vcf']);
$existingDrift['ph-former.vcf'] = 'x';

$shareExisting = [
    ['href' => 'principal:principals/groups/tier-active-foo', 'readOnly' => true],
    ['href' => 'principal:principals/groups/chair-foo', 'readOnly' => true],
    ['href' => 'principal:principals/groups/legacy-superadmin', 'readOnly' => false],
];
$plan = P::sharePlan(P::readerPrincipals('foo'), $shareExisting);

echo json_encode([
    'slug' => [P::slugFor('proj-podcast-working-group'), P::slugFor('legacy-superadmin'), P::slugFor('chair-foo'), P::slugFor('proj-Foo')],
    'bookUri' => [P::bookUri('foo'), P::isOwnedBookUri('ph-active-foo'), P::isOwnedBookUri('ph-active-Foo'), P::isOwnedBookUri('ph-active-')],
    'display' => P::bookDisplayName('Podcast Working Group'),
    'vcard' => P::vcard('zizi', 'Zizi Ex'),
    'vcardEscaped' => P::vcard('ana.b', 'Ana, B; C\\D'),
    'vcardNoName' => P::vcard('nomail', ''),
    'uidFromCard' => [P::uidFromCardUid('ph-zizi'), P::uidFromCardUid('ph-ana.b'), P::uidFromCardUid('97835d41-3ebf'), P::uidFromCardUid(null), P::uidFromCardUid('ph-a b')],
    'cardUris' => array_keys($cards),
    'desiredNames' => array_keys($cards),
    'diffSame' => P::diffCards($cards, $existingSame),
    'diffDrift' => P::diffCards($cards, $existingDrift),
    'diffEmpty' => P::diffCards($cards, []),
    'diffAllGone' => P::diffCards([], $existingDrift),
    'readers' => P::readerPrincipals('foo'),
    'principalPlain' => P::normalizePrincipal('principal:principals/groups/x'),
    'planRemove' => $plan['remove'],
    'planAdd' => array_column($plan['add'], 'href'),
    'planAddReadOnly' => array_column($plan['add'], 'readOnly'),
    'planEmpty' => P::sharePlan(P::readerPrincipals('foo'), []),
    'planNoop' => P::sharePlan(P::readerPrincipals('foo'), [
        ['href' => 'principal:principals/groups/tier-active-foo', 'readOnly' => true],
        ['href' => 'principal:principals/groups/org-admins', 'readOnly' => true],
    ]),
    'encodedGroup' => P::groupPrincipal('a b'),
], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) . "\n";

<?php
// Pure email-preference rules, printed as JSON. Driven by tests/email-prefs.test.mjs.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';
require __DIR__ . '/../../lib/Service/EmailLevelProvider.php';
require __DIR__ . '/../../lib/Service/EmailPreferencePolicy.php';
require __DIR__ . '/../../lib/Service/ProjectTierResolver.php';
require __DIR__ . '/../../lib/Service/NativeMailGuard.php';

use OCA\ProjectHub\Service\EmailLevelProvider as I;
use OCA\ProjectHub\Service\EmailPreferencePolicy as P;
use OCA\ProjectHub\Service\NativeMailGuard as G;
use OCA\ProjectHub\Service\ProjectTierResolver as R;

$overrides = [null, 'immediate', 'digest', 'mentions', 'off', 'junk'];
$bases = ['chair', 'active', 'observer', 'none'];

// Every tier x override x global x channel (x admin base tier for admins).
$table = [];
foreach (P::TIERS as $tier) {
    foreach ($tier === 'admin' ? $bases : ['observer'] as $base) {
        foreach ($overrides as $o) {
            foreach ([false, true] as $off) {
                foreach (P::CHANNELS as $ch) {
                    $table[] = [$tier, $base, $o, $off, $ch, P::effective($tier, $o, $ch, $off, $base)];
                }
            }
        }
    }
}

// Tier changes: the stored override never changes, only the tier does.
$journey = static function (?string $override, array $tiers): array {
    return array_map(static fn (string $t) => [
        'tier' => $t,
        'level' => P::effective($t, $override, 'board', false),
        'source' => P::source($t, $override),
    ], $tiers);
};

$g = ['proj-podcast', 'tier-active-podcast', 'chair-podcast', 'site-members'];

echo json_encode([
    'interfaceConsts' => [I::IMMEDIATE, I::DIGEST, I::OFF],
    'levels' => P::LEVELS,
    'tiers' => P::TIERS,
    'channels' => P::CHANNELS,
    'table' => $table,
    'floors' => array_combine(P::TIERS, array_map([P::class, 'floorFor'], P::TIERS)),
    'defaults' => array_combine(P::TIERS, array_map(static fn ($t) => P::defaultFor($t, 'board'), P::TIERS)),
    'allowed' => array_combine(P::TIERS, array_map([P::class, 'allowedLevels'], P::TIERS)),
    'promoteOff' => $journey('off', ['observer', 'active', 'observer']),
    'promoteMentions' => $journey('mentions', ['observer', 'chair', 'active', 'observer']),
    'promoteNone' => $journey(null, ['observer', 'active', 'observer']),
    'activeImmediateDemoted' => $journey('immediate', ['active', 'observer']),
    'removed' => $journey('immediate', ['active', 'none']),
    'describe' => [
        'activeClamped' => P::describe('active', 'off', false),
        'observerDefault' => P::describe('observer', null, false),
        'adminGlobalOff' => P::describe('admin', null, true),
        'none' => P::describe('none', 'digest', false),
        'bogusTier' => P::describe('owner', 'digest', false),
    ],
    'parseLevel' => [P::parseLevel(null), P::parseLevel(''), P::parseLevel(' DIGEST '), P::parseLevel('all'), P::parseLevel('off')],
    'globalOff' => [P::isGlobalOff(null), P::isGlobalOff(''), P::isGlobalOff('on'), P::isGlobalOff('OFF'), P::isGlobalOff('0')],
    'personalNow' => [P::personalNow(null), P::personalNow(''), P::personalNow('1'), P::personalNow('0'), P::personalNow('junk')],
    'validateLevel' => [
        P::validateLevel([]),
        P::validateLevel(['email' => 'digest']),
        P::validateLevel(['email' => 'default']),
        P::validateLevel(['email' => 'all']),
        P::validateLevel(['email' => 3]),
        P::validateLevel(['email' => null]),
    ],
    'belowFloor' => [
        P::belowFloor('active', 'off'), P::belowFloor('active', 'mentions'), P::belowFloor('active', 'digest'),
        P::belowFloor('chair', 'off'), P::belowFloor('observer', 'off'), P::belowFloor('admin', 'off'),
    ],
    'validateSettings' => [
        P::validateSettings([]),
        P::validateSettings(['global' => 'off', 'personalNow' => false]),
        P::validateSettings(['global' => 'maybe']),
        P::validateSettings(['personalNow' => '0']),
        P::validateSettings(['nativeMail' => 'off']),
        P::validateSettings(['nativeMail' => 'on']),
    ],
    'mode' => [P::parseMode(null), P::parseMode('ON'), P::parseMode('pilot'), P::parseMode('loud')],
    'uiEnabled' => [
        P::uiEnabled('off', 'admin1', ['admin1']),
        P::uiEnabled('on', 'anyone', []),
        P::uiEnabled('pilot', 'admin1', ['admin1']),
        P::uiEnabled('pilot', 'bob', ['admin1']),
        P::uiEnabled('dryrun', null, ['admin1']),
        P::uiEnabled('junk', 'admin1', ['admin1']),
    ],
    'uidList' => P::parseUidList(" admin2, admin1\nadmin3,,admin1 "),
    'intro' => [
        P::introVersion(false, 'on', '0', '0'),
        P::introVersion(true, 'off', '0', '0'),
        P::introVersion(true, 'off', '1', '0'),
        P::introVersion(true, 'pilot', '0', '0'),
        P::introVersion(true, 'on', '1', '0'),
        P::introVersion(true, 'on', '1', '1'),
        P::introVersion(true, 'on', '0', '1'),
    ],
    'resolver' => [
        'chair' => R::fromGroups(false, $g, 'proj-podcast'),
        'chairNotActive' => R::fromGroups(false, ['proj-podcast', 'chair-podcast'], 'proj-podcast'),
        'active' => R::fromGroups(false, ['proj-podcast', 'tier-active-podcast'], 'proj-podcast'),
        'activeRemoved' => R::fromGroups(false, ['tier-active-podcast'], 'proj-podcast'),
        'observer' => R::fromGroups(false, ['proj-podcast'], 'proj-podcast'),
        'otherProject' => R::fromGroups(false, ['proj-comms', 'tier-active-comms'], 'proj-podcast'),
        'noProjGroup' => R::fromGroups(false, ['proj-podcast'], null),
        'superadminActive' => R::fromGroups(false, ['legacy-superadmin', 'proj-podcast', 'tier-active-podcast'], 'proj-podcast'),
        'superadminElsewhere' => R::fromGroups(false, ['legacy-superadmin'], 'proj-podcast'),
        'ncAdmin' => R::fromGroups(true, ['proj-podcast'], 'proj-podcast'),
    ],
    'armed' => [G::isArmed(null), G::isArmed(0), G::isArmed(5), G::isArmed(3600), G::isArmed(86400), G::isArmed(604800)],
], JSON_THROW_ON_ERROR);

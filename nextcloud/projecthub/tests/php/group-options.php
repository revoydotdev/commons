<?php
// Pure GroupOptionsPolicy checks, printed as JSON. Driven by tests/group-options.test.mjs.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/GroupOptionsPolicy.php';
require __DIR__ . '/../../lib/Service/GroupAdminPolicy.php';

use OCA\ProjectHub\Service\GroupOptionsPolicy as P;
use OCA\ProjectHub\Service\GroupAdminPolicy as A;

$cards = [
    ['id' => 1, 'name' => 'A', 'pinned' => true],
    ['id' => 2, 'name' => 'B', 'pinned' => false],
    ['id' => 3, 'name' => 'C', 'pinned' => false],
];
$groups = [
    ['id' => 1, 'name' => 'zeta', 'category' => 'other'],
    ['id' => 2, 'name' => 'Beta Hub', 'category' => 'hubs'],
    ['id' => 3, 'name' => 'alpha hub', 'category' => 'hubs'],
    ['id' => 4, 'name' => 'Mystery', 'category' => 'bogus'],
    ['id' => 5, 'name' => 'Ops WG', 'category' => 'working-groups'],
];

$keys = ['hubs', 'working-groups', 'other', 'admin', 'custom'];
$cats = A::parseCategories('[{"key":"custom","label":"Custom"},{"key":"hubs","label":"Hubs"},{"key":"BAD KEY","label":"x"},{"key":"hubs","label":"dup"},{"key":"z","label":"  "}]');
$order = [];
$trace = A::runRename([
    'pin' => function () use (&$order) { $order[] = 'pin'; return 'ok'; },
    'collective' => fn() => 'ok',
    'groupfolder' => fn() => 'ok',
    'talk' => function () { throw new \RuntimeException('talk down'); },
    'deck' => fn() => 'ok',
]);
$noPin = A::runRename(['pin' => function () { throw new \RuntimeException('no'); }, 'collective' => fn() => 'ok']);
$noCollective = A::runRename(['pin' => fn() => 'ok', 'collective' => function () { throw new \RuntimeException('circle'); }, 'talk' => fn() => 'ok']);

echo json_encode([
    'parseNotify' => [P::parseNotify(null), P::parseNotify(''), P::parseNotify('junk'), P::parseNotify('MENTIONS'), P::parseNotify('off'), P::parseNotify('all')],
    'validate' => [
        P::validate(['hidden' => true]),
        P::validate(['notify' => 'off']),
        P::validate(['hidden' => false, 'notify' => 'mentions']),
        P::validate(['hidden' => 'yes']),
        P::validate(['hidden' => 1]),
        P::validate(['notify' => 'loud']),
        P::validate(['notify' => 3]),
        P::validate([]),
    ],
    'parseIds' => [
        P::parseIds(null), P::parseIds([]), P::parseIds([3, '4', 3]), P::parseIds([0]), P::parseIds(['a']),
        P::parseIds('5'), P::parseIds(['x' => 1]), P::parseIds([1.5]),
    ],
    'shouldNotify' => [
        'off' => P::shouldNotify('off', 'bob', 'bob'),
        'mentionsAuthor' => P::shouldNotify('mentions', 'bob', 'bob'),
        'mentionsOther' => P::shouldNotify('mentions', 'carol', 'bob'),
        'mentionsEmpty' => P::shouldNotify('mentions', '', ''),
        'all' => P::shouldNotify('all', 'carol', 'bob'),
    ],
    'sorted' => array_column(P::sortGroups($groups, ['hubs', 'working-groups', 'other', 'admin']), 'id'),
    'admin' => [
        'defaults' => A::parseCategories(null),
        'defaultsBad' => A::parseCategories('nonsense') === A::DEFAULT_CATEGORIES,
        'defaultsEmptyList' => A::parseCategories('[]') === A::DEFAULT_CATEGORIES,
        'parsed' => $cats,
        'roundTrip' => A::parseCategories(A::serializeCategories($cats)) === $cats,
        'slug' => [A::slugify('Latin America & Caribbean!'), A::slugify('  --  '), A::slugify('Équipe'), strlen(A::slugify(str_repeat('a', 90)))],
        'unique' => [A::uniqueKey('Hubs', ['hubs']), A::uniqueKey('Hubs', ['hubs', 'hubs-2']), A::uniqueKey('New', ['hubs'])],
        'labelTaken' => [A::labelTaken($cats, 'HUBS'), A::labelTaken($cats, 'HUBS', 'hubs'), A::labelTaken($cats, 'nope')],
        'name' => [A::validateName('  Board  '), A::validateName(''), A::validateName('   '), A::validateName('a/b'), A::validateName(str_repeat('x', 121)), A::validateName(str_repeat('x', 120))[1], A::validateName(5)],
        'update' => [
            A::validateGroupUpdate(['name' => ' X '], $keys),
            A::validateGroupUpdate(['category' => 'custom'], $keys),
            A::validateGroupUpdate(['category' => 'nope'], $keys)[1],
            A::validateGroupUpdate(['category' => 3], $keys)[1],
            A::validateGroupUpdate(['name' => ''], $keys)[1],
            A::validateGroupUpdate([], $keys)[1],
        ],
        'categoryFor' => [
            A::categoryFor('Africa Hub', '', $keys),
            A::categoryFor('Podcast Working Group', '', $keys),
            A::categoryFor('Misc', '', $keys),
            A::categoryFor('Africa Hub', 'custom', $keys),
            A::categoryFor('Africa Hub', 'gone', $keys),
            A::categoryFor('Africa Hub', '', ['other', 'admin']),
        ],
        'section' => array_map(fn($x) => [$x['key'], array_column($x['groups'], 'name')], A::section(
            [['key' => 'hubs', 'label' => 'H'], ['key' => 'x', 'label' => 'X'], ['key' => 'other', 'label' => 'O']],
            [['name' => 'b', 'category' => 'hubs'], ['name' => 'A', 'category' => 'hubs'], ['name' => 'z', 'category' => 'ghost']],
        )),
        'sectionDropEmpty' => array_column(A::section([['key' => 'hubs', 'label' => 'H'], ['key' => 'x', 'label' => 'X']], [['name' => 'a', 'category' => 'hubs']], true), 'key'),
        'deleteBlocker' => [A::deleteBlocker('other', []), A::deleteBlocker('hubs', [['category' => 'hubs']]), A::deleteBlocker('x', [['category' => 'hubs']])],
        'gate' => [
            A::canManage('alice', fn($u, $g) => $g === 'legacy-superadmin' && $u === 'alice'),
            A::canManage('bob', fn($u, $g) => $g === 'admin'),
            A::canManage(null, fn() => true),
            A::canManage('', fn() => true),
        ],
        'targets' => A::renameTargets('Board of Directors'),
        'steps' => A::RENAME_STEPS,
        'trace' => $trace,
        'noPin' => $noPin,
        'noCollective' => $noCollective,
    ],
], JSON_UNESCAPED_SLASHES), "\n";

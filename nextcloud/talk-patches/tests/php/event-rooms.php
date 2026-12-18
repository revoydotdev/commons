<?php
declare(strict_types=1);

// Runs the real overlay EventRooms parser/decisions and prints JSON for tests/event-rooms-server.test.mjs.
// No Nextcloud classes are needed: the Nextcloud glue in the class is never called here.
require __DIR__ . '/../../overlay/lib/Commons/EventRooms.php';

use OCA\Talk\Commons\EventRooms as E;

$parse = [
	'valid' => E::parse('{"kukhd5h7":["d6zwjtd2","t4e8h7he","g5z96bbj"]}'),
	'invalidJson' => E::parse('{"kukhd5h7":['),
	'empty' => E::parse(''),
	'null' => E::parse(null),
	'list' => E::parse('["kukhd5h7","d6zwjtd2"]'),
	'scalar' => E::parse('"kukhd5h7"'),
	'emptyObject' => E::parse('{}'),
	'mainAlsoSibling' => E::parse('{"kukhd5h7":["kukhd5h7","d6zwjtd2"]}'),
	'onlyMainAsSibling' => E::parse('{"kukhd5h7":["kukhd5h7"]}'),
	'twoSetsSharedSibling' => E::parse('{"aaaa1111":["bbbb2222","cccc3333"],"dddd4444":["cccc3333","eeee5555"]}'),
	'twoSetsSharedMain' => E::parse('{"aaaa1111":["bbbb2222"],"bbbb2222":["cccc3333"]}'),
	'emptySiblings' => E::parse('{"aaaa1111":[]}'),
	'siblingsNotList' => E::parse('{"aaaa1111":"bbbb2222"}'),
	'badTokens' => E::parse('{"aaaa1111":["BAD","x","../etc",7,null,"bbbb2222"],"NOPE":["cccc3333"]}'),
	'duplicateSibling' => E::parse('{"aaaa1111":["bbbb2222","bbbb2222","cccc3333"]}'),
	'numericMain' => E::parse('{"12345678":["87654321"]}'),
	'order' => E::parse('{"aaaa1111":["zzzz9999","bbbb2222","mmmm5555"]}'),
];

$sets = E::parse('{"aaaa1111":["bbbb2222","cccc3333"],"dddd4444":["eeee5555"]}');
$find = [
	'main' => E::findSet($sets, 'aaaa1111'),
	'sibling' => E::findSet($sets, 'cccc3333'),
	'secondSetMain' => E::findSet($sets, 'dddd4444'),
	'secondSetSibling' => E::findSet($sets, 'eeee5555'),
	'outside' => E::findSet($sets, 'ffff6666'),
	'emptyConfig' => E::findSet([], 'aaaa1111'),
];

$set = ['main' => 'aaaa1111', 'siblings' => ['bbbb2222', 'cccc3333', 'dddd4444']];
$names = ['aaaa1111' => 'Main', 'bbbb2222' => 'Room 2', 'dddd4444' => 'Room 4'];
$entries = [
	'full' => E::entries($set, static fn (string $t): ?string => $names[$t] ?? null),
	'noneExist' => E::entries($set, static fn (string $t): ?string => null),
];

$mr = [];
foreach ([
	'guestMatch' => [$set, 'actor1', 'guests', 'actor1'],
	'notInSet' => [null, 'actor1', 'guests', 'actor1'],
	'noSessionId' => [$set, null, 'guests', 'actor1'],
	'emptySessionId' => [$set, '', 'guests', ''],
	'userAttendee' => [$set, 'alice', 'users', 'alice'],
	'emailAttendee' => [$set, 'a@b.c', 'emails', 'a@b.c'],
	'federatedAttendee' => [$set, 'a@b.c', 'federated_users', 'a@b.c'],
	'idMismatch' => [$set, 'actor1', 'guests', 'actor2'],
	'noAttendee' => [$set, 'actor1', null, null],
] as $name => $args) {
	$mr[$name] = E::mayReenter(...$args);
}

echo json_encode(['parse' => $parse, 'find' => $find, 'entries' => $entries, 'mayReenter' => $mr], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";

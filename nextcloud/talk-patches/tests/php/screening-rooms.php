<?php
declare(strict_types=1);

// Runs the real overlay ScreeningRooms parser and prints JSON for tests/screening-profile.test.mjs.
// No Nextcloud classes are needed: the Nextcloud glue in the class is never called here.
require __DIR__ . '/../../overlay/lib/Commons/ScreeningRooms.php';

use OCA\Talk\Commons\ScreeningRooms as S;

$parse = [
	'valid' => S::parse('["bvgchhmf","79xre285"]'),
	'invalidJson' => S::parse('["bvgchhmf"'),
	'empty' => S::parse(''),
	'null' => S::parse(null),
	'object' => S::parse('{"bvgchhmf":true}'),
	'scalar' => S::parse('"bvgchhmf"'),
	'emptyList' => S::parse('[]'),
	'badEntries' => S::parse('["BAD","x","../etc",7,null,["bvgchhmf"],"79xre285"]'),
	'duplicates' => S::parse('["bvgchhmf","bvgchhmf"]'),
];
$tokens = S::parse('["bvgchhmf","79xre285"]');
$contains = [
	'listed' => S::contains($tokens, 'bvgchhmf'),
	'other' => S::contains($tokens, 'kukhd5h7'),
	'emptyConfig' => S::contains([], 'bvgchhmf'),
];
echo json_encode(['parse' => $parse, 'contains' => $contains], JSON_THROW_ON_ERROR), "\n";

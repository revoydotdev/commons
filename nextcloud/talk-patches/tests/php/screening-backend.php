<?php
declare(strict_types=1);

// Runs the pure parts of the real overlay ScreeningBackend class and prints JSON for
// tests/screening-backend.test.mjs. No Nextcloud classes are needed: the glue is never called here.
require __DIR__ . '/../../overlay/lib/Commons/ScreeningBackend.php';

use OCA\Talk\Commons\ScreeningBackend as B;

$secret = 'test-secret-0064';
$now = 1_800_000_000;
$signed = B::signSource($secret, 4711, 'slrevoy', $now);

$verify = [
	'valid' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'], $signed['sig'], $now),
	'upperCaseSig' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'], strtoupper($signed['sig']), $now),
	'atExpiry' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'], $signed['sig'], $signed['exp']),
	'expired' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'], $signed['sig'], $signed['exp'] + 1),
	'otherFile' => B::verifySource($secret, 4712, 'slrevoy', $signed['exp'], $signed['sig'], $now),
	'otherUser' => B::verifySource($secret, 4711, 'wrposter', $signed['exp'], $signed['sig'], $now),
	'extendedExp' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'] + 3600, $signed['sig'], $now),
	'otherSecret' => B::verifySource('other', 4711, 'slrevoy', $signed['exp'], $signed['sig'], $now),
	'emptySig' => B::verifySource($secret, 4711, 'slrevoy', $signed['exp'], '', $now),
	'emptySecret' => B::verifySource('', 4711, 'slrevoy', $signed['exp'], B::sourceSignature('', 4711, 'slrevoy', $signed['exp']), $now),
];

$fixedRandom = str_repeat('ab', 32);
$headers = [
	'fixed' => B::checksumHeaders($secret, '{"mediaId":"m1"}', $fixedRandom),
	'emptyBody' => B::checksumHeaders($secret, '', $fixedRandom),
	'generated' => B::checksumHeaders($secret, 'x'),
	'generated2' => B::checksumHeaders($secret, 'x'),
	'names' => [B::HEADER_RANDOM, B::HEADER_CHECKSUM],
];

$deny = [];
foreach ([false, true] as $loggedIn) {
	foreach ([1, 2, 3, 4, 5, 6] as $type) {
		foreach ([false, true] as $listed) {
			foreach ([false, true] as $mod) {
				foreach ([false, true] as $admin) {
					$deny[] = [$loggedIn, $type, $listed, $mod, $admin, B::denyReason($loggedIn, $type, $listed, $mod, $admin)];
				}
			}
		}
	}
}

$ranges = [];
foreach ([null, '', 'bytes=0-99', 'bytes=100-', 'bytes=-50', 'bytes=900-2000', 'bytes=1000-', 'bytes=-0',
	'bytes=50-10', 'bytes=0-1,5-6', 'items=0-1', 'bytes=abc'] as $h) {
	$ranges[] = [$h, B::parseRange($h, 1000)];
}

$codes = [];
foreach (['not_allowed', 'unsupported_room', 'not_screening_room', 'service_account_not_allowed', 'not_found', 'file_not_found',
	'no_active_call', 'busy', 'not_configured', 'service_account_missing', 'backend_unreachable', 'backend_error',
	'invalid_action', 'whatever'] as $c) {
	$codes[$c] = B::statusFor($c);
}

$urls = [];
foreach (['http://127.0.0.1:8787/', 'https://screening.example/', 'http://127.0.0.1:8787', 'ftp://x', '', 'not a url',
	'  http://127.0.0.1:8787//  '] as $u) {
	$urls[] = [$u, B::normaliseUrl($u)];
}

$ids = [];
foreach (['m_abc-123', str_repeat('a', 128), str_repeat('a', 129), '', '../x', 'a b', 'a/b'] as $id) {
	$ids[] = [$id, B::isValidId($id)];
}

echo json_encode([
	'secret' => $secret,
	'now' => $now,
	'ttl' => B::SOURCE_TTL,
	'defaultUid' => B::DEFAULT_UID,
	'actions' => B::ACTIONS,
	'signed' => $signed,
	'verify' => $verify,
	'headers' => $headers,
	'deny' => $deny,
	'ranges' => $ranges,
	'serviceError' => [
		'unreachable' => B::serviceError(0, null),
		'withError' => B::serviceError(409, ['error' => ['code' => 'busy', 'message' => 'Already playing']]),
		'garbage' => B::serviceError(500, 'oops'),
	],
	'codes' => $codes,
	'urls' => $urls,
	'ids' => $ids,
], JSON_THROW_ON_ERROR), "\n";

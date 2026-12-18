<?php
declare(strict_types=1);

// Runs the real overlay GuestIdentity sign/verify and prints JSON for tests/guest-identity.test.mjs.
// No Nextcloud classes are needed: the `use` imports are never resolved by these static calls.
require __DIR__ . '/../../overlay/lib/Commons/GuestIdentity.php';

use OCA\Talk\Commons\GuestIdentity as G;

$secret = 'instance-secret';
$actor = sha1('session-1');
$other = sha1('session-2');
$t = 1796918400;
$pw = '';
$v = G::sign($secret, 'kukhd5h7', $actor, $pw, $t);
[$a, $i, $m] = explode('.', (string)$v);

echo json_encode([
	'cookieName' => G::cookieName('kukhd5h7'),
	'cookieNameBad' => [G::cookieName('../x'), G::cookieName('ABC12345'), G::cookieName('')],
	'signed' => $v,
	'roundTrip' => G::verify($secret, 'kukhd5h7', $v, $pw, $t + 60),
	'nearExpiry' => G::verify($secret, 'kukhd5h7', $v, $pw, $t + G::TTL_SECONDS),
	'expired' => G::verify($secret, 'kukhd5h7', $v, $pw, $t + G::TTL_SECONDS + 1),
	'futureSkewOk' => G::verify($secret, 'kukhd5h7', $v, $pw, $t - 200),
	'futureTooFar' => G::verify($secret, 'kukhd5h7', $v, $pw, $t - 301),
	'otherRoom' => G::verify($secret, 'gbs294tb', $v, $pw, $t + 60),
	'otherSecret' => G::verify('different', 'kukhd5h7', $v, $pw, $t + 60),
	'passwordChanged' => G::verify($secret, 'kukhd5h7', $v, '$2y$10$newhash', $t + 60),
	'swappedActor' => G::verify($secret, 'kukhd5h7', $other . '.' . $i . '.' . $m, $pw, $t + 60),
	'tamperedTime' => G::verify($secret, 'kukhd5h7', $a . '.' . ($t + 1) . '.' . $m, $pw, $t + 60),
	'garbage' => [
		G::verify($secret, 'kukhd5h7', null, $pw, $t),
		G::verify($secret, 'kukhd5h7', '', $pw, $t),
		G::verify($secret, 'kukhd5h7', 'a.b', $pw, $t),
		G::verify($secret, 'kukhd5h7', 'a.b.c.d', $pw, $t),
		G::verify($secret, 'kukhd5h7', strtoupper($a) . '.' . $i . '.' . $m, $pw, $t + 60),
		G::verify($secret, 'kukhd5h7', $a . '.0' . $i . '.' . $m, $pw, $t + 60),
		G::verify($secret, 'kukhd5h7', str_repeat('x', 300), $pw, $t),
	],
	'emptySecret' => [G::sign('', 'kukhd5h7', $actor, $pw, $t), G::verify('', 'kukhd5h7', $v, $pw, $t + 60)],
	'signRejects' => [G::sign($secret, 'kukhd5h7', 'not-a-sha1', $pw, $t), G::sign($secret, 'BAD', $actor, $pw, $t), G::sign($secret, 'kukhd5h7', $actor, $pw, 0)],
	'withPassword' => G::verify($secret, 'kukhd5h7', G::sign($secret, 'kukhd5h7', $actor, '$2y$10$abc', $t), '$2y$10$abc', $t + 60),
]);

<?php
declare(strict_types=1);

// Runs the real overlay policy over the full matrix and prints JSON for
// tests/project-tier-permissions.test.mjs. No Nextcloud classes are needed.
require __DIR__ . '/../../overlay/lib/Commons/ProjectTierPolicy.php';

use OCA\Talk\Commons\ProjectTierPolicy as P;

$actors = [
	'admin' => ['users', ['proj-superadmin', 'proj-demo']],
	'ncAdmin' => ['users', ['admin']],
	'chair' => ['users', ['proj-demo', 'tier-active-demo', 'chair-demo']],
	'chairWithoutActive' => ['users', ['proj-demo', 'chair-demo']],
	'active' => ['users', ['proj-demo', 'tier-active-demo']],
	'observer' => ['users', ['proj-demo']],
	'nonMember' => ['users', []],
	'otherProjectChair' => ['users', ['proj-other', 'tier-active-other', 'chair-other']],
	'guest' => ['guests', []],
	'groupsRow' => ['groups', []],
];
$fallbacks = ['full' => 510, 'noJoin' => 510 & ~P::CALL_JOIN];
$rooms = [
	'project' => [['1' => ['demo']], 1, 'tok', []],
	'nonProject' => [['1' => ['demo']], 2, 'other', []],
	'public' => [['1' => ['demo']], 1, 'pub', ['pub']],
];

$rows = [];
foreach ($rooms as $roomName => [$map, $id, $token, $public]) {
	foreach ([true, false] as $enforced) {
		foreach ($actors as $actorName => [$type, $groups]) {
			foreach ($fallbacks as $fbName => $fb) {
				$slugs = P::slugsForRoom($map, $id, $token, $public);
				$role = ($type === 'users' && $slugs) ? P::role($groups, $slugs) : null;
				$d = P::decide($enforced, $slugs, $type, $role, $fb);
				$rows[] = [
					'room' => $roomName, 'enforced' => $enforced, 'actor' => $actorName, 'fallback' => $fbName,
					'upstream' => $d === null,
					'permissions' => $d['permissions'] ?? null,
					'moderator' => $d['moderator'] ?? null,
					'tier' => $d['tier'] ?? null,
				];
			}
		}
	}
}

// Failure cases: the room map lookup failed, and a user whose groups could not be read.
$failures = [];
foreach (['users', 'guests'] as $type) {
	foreach ([510, 0] as $fb) {
		$slugs = P::slugsForRoom(null, 1, 'tok', []);
		$failures[] = ['case' => 'mapNull', 'type' => $type, 'fallback' => $fb, 'slugs' => $slugs, 'decision' => P::decide(true, $slugs, $type, null, $fb)];
		$failures[] = ['case' => 'mapNullPublicToken', 'type' => $type, 'fallback' => $fb, 'decision' => P::decide(true, P::slugsForRoom(null, 1, 'pub', ['pub']), $type, null, $fb)];
	}
}
$failures[] = ['case' => 'roleNull', 'decision' => P::decide(true, ['demo'], 'users', null, 510)];
$failures[] = ['case' => 'switchOffMapNull', 'decision' => P::decide(false, null, 'users', null, 510)];

$helpers = [
	'slugs' => [
		'proj-demo' => P::slugFromGroup('proj-demo'),
		'PROJ-Demo' => P::slugFromGroup('PROJ-Demo'),
		'proj-superadmin' => P::slugFromGroup('proj-superadmin'),
		'proj-' => P::slugFromGroup('proj-'),
		'proj--x' => P::slugFromGroup('proj--x'),
		'chair-demo' => P::slugFromGroup('chair-demo'),
		'tier-active-demo' => P::slugFromGroup('tier-active-demo'),
		'proj-a-b-2' => P::slugFromGroup('proj-a-b-2'),
	],
	'roomMap' => P::buildRoomMap([
		['room_id' => '7', 'actor_id' => 'proj-zeta'],
		['room_id' => '7', 'actor_id' => 'proj-alpha'],
		['room_id' => '7', 'actor_id' => 'proj-alpha'],
		['room_id' => '7', 'actor_id' => 'proj-superadmin'],
		['room_id' => '8', 'actor_id' => 'proj-superadmin'],
		['room_id' => '9', 'actor_id' => 'PROJ-Beta'],
	]),
	'globalAdminGroup' => [
		'roleProjAdmin' => P::role(['proj-admin'], ['demo']),
		'roleLegacy' => P::role(['proj-superadmin'], ['demo']),
		'slugProjAdmin' => P::slugFromGroup('proj-admin'),
		'roomMap' => P::buildRoomMap([
			['room_id' => '20', 'actor_id' => 'proj-admin'],
			['room_id' => '21', 'actor_id' => 'proj-admin'],
			['room_id' => '21', 'actor_id' => 'proj-demo'],
			['room_id' => '21', 'actor_id' => 'proj-superadmin'],
		]),
	],
	'multiSlugRole' => [
		'chairOfSecond' => P::role(['proj-a', 'proj-b', 'tier-active-b', 'chair-b'], ['a', 'b']),
		'activeFirstChairSecond' => P::role(['tier-active-a', 'tier-active-b', 'chair-b'], ['a', 'b']),
		'chairWithoutActiveInSlug' => P::role(['chair-a', 'tier-active-b'], ['a', 'b']),
		'caseInsensitive' => P::role(['Chair-Demo', 'TIER-ACTIVE-demo'], ['demo']),
		'chairOfUnrelated' => P::role(['chair-x', 'tier-active-x'], ['demo']),
	],
	'sidebar' => [
		'adminOut' => P::sidebarVisible('admin', 0), 'chairOut' => P::sidebarVisible('chair', 0),
		'activeOut' => P::sidebarVisible('active', 0), 'observerOut' => P::sidebarVisible('observer', 0),
		'nullOut' => P::sidebarVisible(null, 0), 'observerIn' => P::sidebarVisible('observer', 1),
		'nullIn' => P::sidebarVisible(null, 3), 'unknownOut' => P::sidebarVisible('x', 0),
	],
	'slugsForRoom' => [
		'missing' => P::slugsForRoom([1 => ['a']], 5, 't', []),
		'present' => P::slugsForRoom([1 => ['a']], 1, 't', []),
		'public' => P::slugsForRoom([1 => ['a']], 1, 'pub', ['pub']),
		'nullMap' => P::slugsForRoom(null, 1, 't', []),
	],
];

echo json_encode([
	'bits' => [
		'callStart' => P::CALL_START, 'callJoin' => P::CALL_JOIN, 'lobbyIgnore' => P::LOBBY_IGNORE,
		'audio' => P::PUBLISH_AUDIO, 'video' => P::PUBLISH_VIDEO, 'screen' => P::PUBLISH_SCREEN,
		'chat' => P::CHAT, 'react' => P::REACT, 'maxDefault' => P::MAX_DEFAULT,
		'activeBits' => P::ACTIVE_BITS, 'chairBits' => P::CHAIR_BITS,
	],
	'rows' => $rows,
	'failures' => $failures,
	'helpers' => $helpers,
], JSON_THROW_ON_ERROR);

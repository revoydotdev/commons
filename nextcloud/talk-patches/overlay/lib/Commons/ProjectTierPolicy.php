<?php

declare(strict_types=1);

/**
 * Commons: who may do what in a project's Talk room. Pure (no Nextcloud classes) so
 * tests/php/project-tier-policy.php can load it on its own. ProjectTierResolver gathers the
 * inputs (switch, room slugs, the actor's groups); this class only decides.
 *
 * Roles: admin (NC admin or proj-admin) > chair (chair-<s> AND tier-active-<s>) >
 * active (tier-active-<s>) > observer. Only admins moderate. The bit literals are copies of
 * OCA\Talk\Model\Attendee::PERMISSIONS_* (Talk 24.0.3); the build test checks them.
 */

namespace OCA\Talk\Commons;

final class ProjectTierPolicy {
	public const ROLE_ADMIN = 'admin';
	public const ROLE_CHAIR = 'chair';
	public const ROLE_ACTIVE = 'active';
	public const ROLE_OBSERVER = 'observer';

	public const CALL_START = 2;
	public const CALL_JOIN = 4;
	public const LOBBY_IGNORE = 8;
	public const PUBLISH_AUDIO = 16;
	public const PUBLISH_VIDEO = 32;
	public const PUBLISH_SCREEN = 64;
	public const CHAT = 128;
	public const REACT = 256;
	public const MAX_DEFAULT = 510;
	/** join, audio, video, screen, chat, react: no CALL_START (D1). */
	public const ACTIVE_BITS = 500;
	public const CHAIR_BITS = 502;

	/**
	 * proj-admin is the global-admin group since 2026-12-02 (and the Admin project's own group);
	 * drop proj-superadmin once it is retired.
	 */
	public const ADMIN_GROUPS = ['admin', 'proj-admin', 'proj-superadmin'];
	/** Attached to every project room for the global admins; a project only where it is the sole one. */
	public const GLOBAL_PROJECT_SLUG = 'admin';
	public const ACTOR_USERS = 'users';

	/** The slug of a project group ("proj-foo" => "foo"), null for anything else. */
	public static function slugFromGroup(string $gid): ?string {
		$gid = strtolower($gid);
		if ($gid === 'proj-superadmin' || preg_match('/^proj-([a-z0-9][a-z0-9-]*)$/', $gid, $m) !== 1) {
			return null;
		}
		return $m[1];
	}

	/**
	 * @param iterable<array{room_id: int|string, actor_id: string}> $rows groups attendees
	 * @return array<int, list<string>> room id => sorted unique slugs
	 */
	public static function buildRoomMap(iterable $rows): array {
		$map = [];
		foreach ($rows as $row) {
			$slug = self::slugFromGroup((string)($row['actor_id'] ?? ''));
			if ($slug === null) {
				continue;
			}
			$map[(int)$row['room_id']][$slug] = true;
		}
		$out = [];
		foreach ($map as $roomId => $slugs) {
			// proj-admin sits in every project room for the global admins; it names the room's
			// project only in the Admin room, where it is the only project group.
			if (count($slugs) > 1) {
				unset($slugs[self::GLOBAL_PROJECT_SLUG]);
			}
			$list = array_map('strval', array_keys($slugs));
			sort($list);
			$out[$roomId] = $list;
		}
		return $out;
	}

	/**
	 * @param ?array<int, list<string>> $map null when the lookup failed
	 * @param list<string> $publicTokens tokens of the "<Group> - Public" rooms
	 * @return ?list<string> null = lookup failed (fail closed), [] = not a governed project room
	 */
	public static function slugsForRoom(?array $map, int $roomId, string $token, array $publicTokens): ?array {
		if ($map === null) {
			return null;
		}
		if (in_array($token, $publicTokens, true)) {
			return [];
		}
		return $map[$roomId] ?? [];
	}

	/**
	 * @param list<string> $userGroupIds
	 * @param list<string> $slugs
	 */
	public static function role(array $userGroupIds, array $slugs): string {
		$groups = array_flip(array_map('strtolower', $userGroupIds));
		foreach (self::ADMIN_GROUPS as $admin) {
			if (isset($groups[$admin])) {
				return self::ROLE_ADMIN;
			}
		}
		$active = false;
		foreach ($slugs as $slug) {
			$slug = strtolower($slug);
			if (!isset($groups['tier-active-' . $slug])) {
				continue;
			}
			if (isset($groups['chair-' . $slug])) {
				return self::ROLE_CHAIR;
			}
			$active = true;
		}
		return $active ? self::ROLE_ACTIVE : self::ROLE_OBSERVER;
	}

	/**
	 * @param ?list<string> $slugs from slugsForRoom()
	 * @param int $fallback what upstream's fallback chain would grant this attendee
	 * @return ?array{permissions: int, moderator: bool, tier: string} null = run upstream code unchanged
	 */
	public static function decide(bool $enforced, ?array $slugs, string $actorType, ?string $role, int $fallback): ?array {
		if (!$enforced || $slugs === []) {
			return null;
		}
		$observer = ['permissions' => $fallback & self::CALL_JOIN, 'moderator' => false, 'tier' => self::ROLE_OBSERVER];
		if ($slugs === null || $actorType !== self::ACTOR_USERS || $role === null) {
			return $observer;
		}
		return match ($role) {
			self::ROLE_ADMIN => ['permissions' => self::MAX_DEFAULT, 'moderator' => true, 'tier' => self::ROLE_ADMIN],
			self::ROLE_CHAIR => ['permissions' => self::CHAIR_BITS, 'moderator' => false, 'tier' => self::ROLE_CHAIR],
			self::ROLE_ACTIVE => ['permissions' => self::ACTIVE_BITS, 'moderator' => false, 'tier' => self::ROLE_ACTIVE],
			default => $observer,
		};
	}

	/** Mirrored in the sidebar filter (overlay/src/utils/projectTierVisibility.js). */
	public static function sidebarVisible(?string $tier, int $inCall): bool {
		return $inCall !== 0 || in_array($tier, [self::ROLE_ADMIN, self::ROLE_CHAIR, self::ROLE_ACTIVE], true);
	}
}

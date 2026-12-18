<?php

declare(strict_types=1);

/**
 * Commons: Nextcloud glue for ProjectTierPolicy. Reads the switch, the room map and group
 * membership, then asks the policy. Every read is cached (per request and, for the room map and
 * member sets, in the distributed cache) and wrapped so a failure degrades as documented in
 * docs/infra/nextcloud-talk/README.md instead of breaking Talk.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Model\Attendee;
use OCA\Talk\Room;
use OCP\ICacheFactory;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IGroupManager;
use OCP\IUserManager;
use OCP\IUserSession;
use OCP\Server;
use Psr\Log\LoggerInterface;

final class ProjectTierResolver {
	private const APP = 'projecthub';
	private const SWITCH_KEY = 'tier_enforcement';
	private const MAP_KEY = 'room-map-v1';
	private const MAP_TTL = 300;
	private const MEMBERS_TTL = 60;

	private static ?bool $enforced = null;
	/** @var ?array<int, list<string>> */
	private static ?array $roomMap = null;
	private static bool $roomMapLoaded = false;
	private static bool $roomMapErrorLogged = false;
	/** @var ?list<string> */
	private static ?array $publicTokens = null;
	/** @var ?list<string> */
	private static ?array $ownGroups = null;
	/** @var array<string, array<string, true>> */
	private static array $sets = [];
	/** @var array<string, ?string> */
	private static array $roles = [];

	/**
	 * @param callable(): int $fallback upstream getPermissionsFromFallbackChain(), called lazily
	 * @return ?array{permissions: int, moderator: bool, tier: string} null = upstream behaviour
	 */
	public static function decisionFor(Room $room, Attendee $attendee, callable $fallback): ?array {
		if (!self::enforced()) {
			return null;
		}
		$slugs = self::slugsFor($room);
		if ($slugs === []) {
			return null;
		}
		$actorType = $attendee->getActorType();
		$role = $actorType === Attendee::ACTOR_USERS && $slugs !== null
			? self::roleFor($attendee->getActorId(), $slugs)
			: null;
		return ProjectTierPolicy::decide(true, $slugs, $actorType, $role, $fallback());
	}

	/** True when the room is governed by tiers (an unknown room map counts as governed: fail closed). */
	public static function isEnforcedProjectRoom(Room $room): bool {
		return self::enforced() && self::slugsFor($room) !== [];
	}

	public static function sidebarTier(Room $room, Attendee $attendee): ?string {
		$decision = self::decisionFor($room, $attendee, static fn (): int => 0);
		return $decision['tier'] ?? null;
	}

	/**
	 * Commons 0042: may this user start or stop a recording in this room? Global admins (Nextcloud admin
	 * or proj-admin) anywhere; otherwise only an effective chair (chair-<slug> and tier-active-<slug>) of
	 * one of the room's project groups. Independent of tier_enforcement. Fails closed.
	 */
	public static function mayRecord(Room $room, string $uid): bool {
		try {
			$user = Server::get(IUserManager::class)->get($uid);
			if ($user === null) {
				return false;
			}
			$groups = array_values(Server::get(IGroupManager::class)->getUserGroupIds($user));
			// role() returns admin for the ADMIN_GROUPS (admin, proj-admin, proj-superadmin) whatever the slugs.
			if (ProjectTierPolicy::role($groups, []) === ProjectTierPolicy::ROLE_ADMIN) {
				return true;
			}
			$slugs = self::slugsFor($room);
			if ($slugs === null || $slugs === []) {
				return false;
			}
			return ProjectTierPolicy::role($groups, $slugs) === ProjectTierPolicy::ROLE_CHAIR;
		} catch (\Throwable $e) {
			self::log('recording permission check failed; refusing', $e);
			return false;
		}
	}

	/**
	 * Global admin: in proj-admin or (until it is retired) proj-superadmin. Not the Nextcloud `admin`
	 * group; callers that admit it check IGroupManager::isAdmin themselves. Fails closed.
	 */
	public static function isGlobalAdmin(string $uid): bool {
		try {
			$user = Server::get(IUserManager::class)->get($uid);
			if ($user === null) {
				return false;
			}
			$ids = array_map('strtolower', Server::get(IGroupManager::class)->getUserGroupIds($user));
			foreach (ProjectTierPolicy::ADMIN_GROUPS as $gid) {
				if ($gid !== 'admin' && in_array($gid, $ids, true)) {
					return true;
				}
			}
		} catch (\Throwable $e) {
			self::log('global admin check failed; refusing', $e);
		}
		return false;
	}

	public static function invalidateRoomMap(): void {
		self::$roomMap = null;
		self::$roomMapLoaded = false;
		self::$roles = [];
		try {
			self::cache()->remove(self::MAP_KEY);
		} catch (\Throwable) {
		}
	}

	public static function resetForTests(): void {
		self::$enforced = null;
		self::$roomMap = null;
		self::$roomMapLoaded = false;
		self::$roomMapErrorLogged = false;
		self::$publicTokens = null;
		self::$ownGroups = null;
		self::$sets = [];
		self::$roles = [];
	}

	private static function enforced(): bool {
		if (self::$enforced === null) {
			try {
				self::$enforced = Server::get(IConfig::class)->getAppValue(self::APP, self::SWITCH_KEY, '0') === '1';
			} catch (\Throwable $e) {
				self::log('tier_enforcement could not be read, treating it as off', $e);
				self::$enforced = false;
			}
		}
		return self::$enforced;
	}

	/** @return ?list<string> */
	private static function slugsFor(Room $room): ?array {
		return ProjectTierPolicy::slugsForRoom(self::roomMap(), $room->getId(), $room->getToken(), self::publicTokens());
	}

	/** @return list<string> tokens of the "<Group> - Public" rooms */
	private static function publicTokens(): array {
		if (self::$publicTokens === null) {
			$tokens = [];
			try {
				$config = Server::get(IConfig::class);
				foreach ($config->getAppKeys(self::APP) as $key) {
					if (str_starts_with($key, 'public_room.')) {
						$value = $config->getAppValue(self::APP, $key, '');
						if ($value !== '') {
							$tokens[] = $value;
						}
					}
				}
			} catch (\Throwable $e) {
				self::log('public room tokens could not be read', $e);
			}
			self::$publicTokens = $tokens;
		}
		return self::$publicTokens;
	}

	/** @return ?array<int, list<string>> null = lookup failed */
	private static function roomMap(): ?array {
		if (self::$roomMapLoaded) {
			return self::$roomMap;
		}
		self::$roomMapLoaded = true;
		self::$roomMap = null;
		$cache = null;
		try {
			$cache = self::cache();
			$raw = $cache->get(self::MAP_KEY);
			if (is_string($raw)) {
				$decoded = json_decode($raw, true);
				if (is_array($decoded)) {
					$map = [];
					foreach ($decoded as $roomId => $slugs) {
						$map[(int)$roomId] = array_values(array_map('strval', (array)$slugs));
					}
					return self::$roomMap = $map;
				}
			}
		} catch (\Throwable) {
			$cache = null;
		}
		try {
			$query = Server::get(IDBConnection::class)->getQueryBuilder();
			$query->select('room_id', 'actor_id')
				->from('talk_attendees')
				->where($query->expr()->eq('actor_type', $query->createNamedParameter(Attendee::ACTOR_GROUPS)))
				->andWhere($query->expr()->like('actor_id', $query->createNamedParameter('proj-%')));
			$result = $query->executeQuery();
			$rows = $result->fetchAll();
			$result->closeCursor();
			self::$roomMap = ProjectTierPolicy::buildRoomMap($rows);
		} catch (\Throwable $e) {
			if (!self::$roomMapErrorLogged) {
				self::$roomMapErrorLogged = true;
				self::log('project room map lookup failed; project rooms fail closed', $e);
			}
			return self::$roomMap = null;
		}
		if ($cache !== null) {
			try {
				$cache->set(self::MAP_KEY, json_encode(self::$roomMap), self::MAP_TTL);
			} catch (\Throwable) {
			}
		}
		return self::$roomMap;
	}

	/** @param list<string> $slugs */
	private static function roleFor(string $uid, array $slugs): ?string {
		$memo = $uid . '|' . implode(',', $slugs);
		if (array_key_exists($memo, self::$roles)) {
			return self::$roles[$memo];
		}
		try {
			$own = Server::get(IUserSession::class)->getUser();
			if ($own !== null && $own->getUID() === $uid) {
				self::$ownGroups ??= array_values(Server::get(IGroupManager::class)->getUserGroupIds($own));
				$groups = self::$ownGroups;
			} else {
				$groups = [];
				if (isset(self::set('admins-v1', ProjectTierPolicy::ADMIN_GROUPS)[$uid])) {
					$groups[] = 'proj-admin';
				}
				foreach ($slugs as $slug) {
					if (isset(self::set('active-v1-' . $slug, ['tier-active-' . $slug])[$uid])) {
						$groups[] = 'tier-active-' . $slug;
					}
					if (isset(self::set('chair-v1-' . $slug, ['chair-' . $slug])[$uid])) {
						$groups[] = 'chair-' . $slug;
					}
				}
			}
			return self::$roles[$memo] = ProjectTierPolicy::role($groups, $slugs);
		} catch (\Throwable $e) {
			self::log('group lookup failed; treating the user as an observer', $e);
			return self::$roles[$memo] = null;
		}
	}

	/**
	 * Members (uid => true) of the union of the named groups, cached 60 s.
	 *
	 * @param list<string> $groupIds
	 * @return array<string, true>
	 */
	private static function set(string $key, array $groupIds): array {
		if (isset(self::$sets[$key])) {
			return self::$sets[$key];
		}
		$cacheKey = 'members-' . $key;
		try {
			$raw = self::cache()->get($cacheKey);
			if (is_string($raw)) {
				$decoded = json_decode($raw, true);
				if (is_array($decoded)) {
					return self::$sets[$key] = array_fill_keys(array_map('strval', $decoded), true);
				}
			}
		} catch (\Throwable) {
		}
		$groupManager = Server::get(IGroupManager::class);
		$uids = [];
		foreach ($groupIds as $gid) {
			$group = $groupManager->get($gid);
			if ($group === null) {
				continue;
			}
			foreach ($group->getUsers() as $user) {
				$uids[$user->getUID()] = true;
			}
		}
		try {
			self::cache()->set($cacheKey, json_encode(array_keys($uids)), self::MEMBERS_TTL);
		} catch (\Throwable) {
		}
		return self::$sets[$key] = $uids;
	}

	private static function cache(): \OCP\ICache {
		return Server::get(ICacheFactory::class)->createDistributed('commons_tier');
	}

	private static function log(string $message, \Throwable $e): void {
		try {
			Server::get(LoggerInterface::class)->error('Commons project tiers: ' . $message, ['exception' => $e]);
		} catch (\Throwable) {
		}
	}
}

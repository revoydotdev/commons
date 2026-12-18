<?php

declare(strict_types=1);

/**
 * Commons screening backend (patch 0064): the server, not a browser, plays a film into a Talk call.
 * The film is encoded once by the `commons-screening` service and published into the call by its service
 * account; this class holds the Talk side's rules (see docs/plans/talk-screening-backend.md):
 *
 *  - config (app `spreed`): `commons_screening_backend_url`, `commons_screening_backend_secret` (sensitive),
 *    `commons_screening_service_uid` (default `commons-screening`). Off when the URL or the secret is empty.
 *  - requests to the service carry `X-Commons-Screening-Random` and `X-Commons-Screening-Checksum`
 *    = hex(HMAC-SHA256(secret, random . body)), like Talk's recording backend.
 *  - the service downloads the picked file from a stateless signed URL:
 *    `fileId`, `uid`, `exp`, `sig` = hex(HMAC-SHA256(secret, "fileId|uid|exp")).
 *  - who may screen: a logged-in moderator/owner of a group or public room, or a global admin.
 *
 * Everything above `// Nextcloud glue` is pure and tested by tests/php/screening-backend.php without
 * Nextcloud.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Participant;
use OCA\Talk\Room;
use OCP\IAppConfig;
use OCP\IGroupManager;
use OCP\Server;

final class ScreeningBackend {
	public const CONFIG_APP = 'spreed';
	public const KEY_URL = 'commons_screening_backend_url';
	public const KEY_SECRET = 'commons_screening_backend_secret';
	public const KEY_UID = 'commons_screening_service_uid';
	public const DEFAULT_UID = 'commons-screening';

	public const HEADER_RANDOM = 'X-Commons-Screening-Random';
	public const HEADER_CHECKSUM = 'X-Commons-Screening-Checksum';
	/** Signed source URLs stay valid this long: long enough for a slow download of a 2-hour film. */
	public const SOURCE_TTL = 6 * 3600;
	public const ID_REGEX = '/^[A-Za-z0-9_-]{1,128}$/';
	public const ACTIONS = ['start', 'pause', 'resume', 'seek', 'stop'];

	// Room types from OCA\Talk\Room, repeated so the pure part runs without Nextcloud.
	private const ROOM_GROUP = 2;
	private const ROOM_PUBLIC = 3;

	/**
	 * @return array{random: string, checksum: string} headers for a request with this body
	 */
	public static function checksumHeaders(string $secret, string $body, ?string $random = null): array {
		$random ??= bin2hex(random_bytes(32));
		return [
			'random' => $random,
			'checksum' => hash_hmac('sha256', $random . $body, $secret),
		];
	}

	public static function sourceSignature(string $secret, int $fileId, string $uid, int $exp): string {
		return hash_hmac('sha256', $fileId . '|' . $uid . '|' . $exp, $secret);
	}

	/**
	 * @return array{fileId: int, uid: string, exp: int, sig: string} query parameters of a source URL
	 */
	public static function signSource(string $secret, int $fileId, string $uid, int $now): array {
		$exp = $now + self::SOURCE_TTL;
		return ['fileId' => $fileId, 'uid' => $uid, 'exp' => $exp, 'sig' => self::sourceSignature($secret, $fileId, $uid, $exp)];
	}

	/** A source URL is good until `exp` (inclusive) and only with its own signature. */
	public static function verifySource(string $secret, int $fileId, string $uid, int $exp, string $sig, int $now): bool {
		if ($secret === '' || $fileId <= 0 || $uid === '' || $sig === '' || $exp < $now) {
			return false;
		}
		return hash_equals(self::sourceSignature($secret, $fileId, $uid, $exp), strtolower($sig));
	}

	/**
	 * Who may prepare and control a screening in a room.
	 *
	 * @return ?string null when allowed, else an error code
	 */
	public static function denyReason(bool $loggedIn, int $roomType, bool $isScreeningRoom, bool $isModerator, bool $isAdmin): ?string {
		if (!$loggedIn) {
			return 'not_allowed';
		}
		if ($roomType !== self::ROOM_GROUP && $roomType !== self::ROOM_PUBLIC) {
			return 'unsupported_room';
		}
		// Only rooms listed in spreed commons_screening_rooms (the same list that switches on the 0046 profile).
		if (!$isScreeningRoom) {
			return 'not_screening_room';
		}
		return ($isModerator || $isAdmin) ? null : 'not_allowed';
	}

	public static function isValidId(string $id): bool {
		return preg_match(self::ID_REGEX, $id) === 1;
	}

	/** Base URL normalised to end without a slash; '' when unusable. */
	public static function normaliseUrl(string $url): string {
		$url = trim($url);
		if (!preg_match('#^https?://[^/\s]+#i', $url)) {
			return '';
		}
		return rtrim($url, '/');
	}

	/**
	 * One `bytes=` range of a file of $size bytes.
	 *
	 * @return ?array{0: int, 1: int} [first, last] inclusive; null = serve the whole file; [-1, -1] = unsatisfiable
	 */
	public static function parseRange(?string $header, int $size): ?array {
		if ($header === null || trim($header) === '') {
			return null;
		}
		if (!preg_match('/^\s*bytes=(\d*)-(\d*)\s*$/', $header, $m) || ($m[1] === '' && $m[2] === '')) {
			return null; // multi-range or junk: send everything (allowed by RFC 9110)
		}
		if ($size <= 0) {
			return [-1, -1];
		}
		if ($m[1] === '') {
			$suffix = (int)$m[2];
			if ($suffix === 0) {
				return [-1, -1];
			}
			return [max(0, $size - $suffix), $size - 1];
		}
		$first = (int)$m[1];
		$last = $m[2] === '' ? $size - 1 : min((int)$m[2], $size - 1);
		if ($first >= $size || $last < $first) {
			return [-1, -1];
		}
		return [$first, $last];
	}

	/**
	 * The error object the frontend shows for a failed service call.
	 *
	 * @param mixed $decoded decoded JSON body of the service, if any
	 * @return array{code: string, message: string}
	 */
	public static function serviceError(int $status, mixed $decoded): array {
		if (is_array($decoded) && is_array($decoded['error'] ?? null) && is_string($decoded['error']['code'] ?? null)) {
			return ['code' => $decoded['error']['code'], 'message' => (string)($decoded['error']['message'] ?? '')];
		}
		if ($status === 0) {
			return ['code' => 'backend_unreachable', 'message' => 'The screening service did not answer.'];
		}
		return ['code' => 'backend_error', 'message' => 'The screening service answered HTTP ' . $status . '.'];
	}

	/** HTTP status for our own error codes. */
	public static function statusFor(string $code): int {
		return match ($code) {
			'not_allowed', 'unsupported_room', 'not_screening_room', 'service_account_not_allowed' => 403,
			'not_found', 'file_not_found' => 404,
			'no_active_call', 'busy' => 409,
			'not_configured', 'service_account_missing' => 503,
			'backend_unreachable', 'backend_error' => 502,
			default => 400,
		};
	}

	// ------------------------------------------------------------------ Nextcloud glue

	/** @return array{url: string, secret: string, uid: string} */
	public static function config(): array {
		// IAppConfig, not the deprecated IConfig::getAppValue: the secret is stored with --sensitive, and
		// getAppValue returns a sensitive value still encrypted ($CRYPT$...), so every HMAC was wrong.
		$config = Server::get(IAppConfig::class);
		$uid = trim($config->getValueString(self::CONFIG_APP, self::KEY_UID, self::DEFAULT_UID));
		return [
			'url' => self::normaliseUrl($config->getValueString(self::CONFIG_APP, self::KEY_URL, '')),
			'secret' => $config->getValueString(self::CONFIG_APP, self::KEY_SECRET, ''),
			'uid' => $uid !== '' ? $uid : self::DEFAULT_UID,
		];
	}

	public static function isEnabled(?array $config = null): bool {
		$config ??= self::config();
		return $config['url'] !== '' && $config['secret'] !== '';
	}

	/** Portal admins (silo admins included) may screen as well as global admins. */
	public const EXTRA_ADMIN_GROUPS = ['commons-admins'];

	/**
	 * Nextcloud admins, global admins (proj-admin, legacy proj-superadmin) and every portal admin (commons-admins).
	 */
	public static function isAdmin(?string $uid): bool {
		if (self::isGlobalAdmin($uid)) {
			return true;
		}
		try {
			$user = Server::get(\OCP\IUserManager::class)->get((string)$uid);
			if ($user === null) {
				return false;
			}
			$ids = array_map('strtolower', Server::get(IGroupManager::class)->getUserGroupIds($user));
			return array_intersect(self::EXTRA_ADMIN_GROUPS, $ids) !== [];
		} catch (\Throwable) {
			return false;
		}
	}

	public static function isGlobalAdmin(?string $uid): bool {
		if ($uid === null || $uid === '') {
			return false;
		}
		try {
			if (Server::get(IGroupManager::class)->isAdmin($uid)) {
				return true;
			}
		} catch (\Throwable) {
			return false;
		}
		return ProjectTierResolver::isGlobalAdmin($uid);
	}

	/**
	 * Room payload `commonsScreeningBackend` for the current participant: the frontend shows "Screen a film"
	 * only with canStart, and every viewer recognises the service account's screen by serviceUid.
	 *
	 * @return array{enabled: bool, serviceUid: string, canStart: bool}
	 */
	public static function payloadFor(Room $room, Participant $participant): array {
		try {
			$config = self::config();
		} catch (\Throwable) {
			return ['enabled' => false, 'serviceUid' => self::DEFAULT_UID, 'canStart' => false];
		}
		$enabled = self::isEnabled($config);
		$canStart = false;
		if ($enabled) {
			$attendee = $participant->getAttendee();
			$uid = $attendee->getActorType() === 'users' ? $attendee->getActorId() : null;
			$isModerator = $participant->hasModeratorPermissions(false);
			// Formatted for every room in the list: only look up groups when it can matter.
			$canStart = self::denyReason(
				$uid !== null,
				$room->getType(),
				ScreeningRooms::isScreening($room),
				$isModerator,
				!$isModerator && $uid !== null && ScreeningRooms::isScreening($room) && self::isAdmin($uid),
			) === null;
		}
		return ['enabled' => $enabled, 'serviceUid' => $config['uid'], 'canStart' => $canStart];
	}
}

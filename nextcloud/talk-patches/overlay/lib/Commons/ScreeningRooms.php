<?php

declare(strict_types=1);

/**
 * Commons "screening rooms" (patch 0046): rooms where a screen share is treated as a film screening
 * (high-bandwidth screen lane, cameras yield while it runs; the client does the work). Configured by
 * app config `spreed` / `commons_screening_rooms`, a JSON list of room tokens:
 *
 *     ["bvgchhmf","79xre285"]
 *
 * Missing or invalid JSON, or anything that is not a list, means the feature is off everywhere. The
 * parsing is a pure static function (tested by tests/php/screening-rooms.php without Nextcloud); only
 * isScreening() touches Nextcloud.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Room;
use OCP\IConfig;
use OCP\Server;

final class ScreeningRooms {
	public const CONFIG_APP = 'spreed';
	public const CONFIG_KEY = 'commons_screening_rooms';
	private const TOKEN_REGEX = '/^[a-z0-9]{4,30}$/';

	/** @var ?array<string, true> parsed config of this request */
	private static ?array $tokens = null;

	/**
	 * Parse the raw config value. Only a JSON list counts; entries that are not tokens are dropped,
	 * duplicates collapse.
	 *
	 * @return array<string, true> token => true
	 */
	public static function parse(?string $json): array {
		if ($json === null || trim($json) === '') {
			return [];
		}
		try {
			$decoded = json_decode($json, true, 4, JSON_THROW_ON_ERROR);
		} catch (\Throwable) {
			return [];
		}
		if (!is_array($decoded) || !array_is_list($decoded)) {
			return [];
		}
		$tokens = [];
		foreach ($decoded as $token) {
			if (is_string($token) && preg_match(self::TOKEN_REGEX, $token) === 1) {
				$tokens[$token] = true;
			}
		}
		return $tokens;
	}

	/** @param array<string, true> $tokens */
	public static function contains(array $tokens, string $token): bool {
		return isset($tokens[$token]);
	}

	// ------------------------------------------------------------------ Nextcloud glue

	public static function isScreening(Room $room): bool {
		if (self::$tokens === null) {
			try {
				$raw = Server::get(IConfig::class)->getAppValue(self::CONFIG_APP, self::CONFIG_KEY, '');
			} catch (\Throwable) {
				$raw = '';
			}
			self::$tokens = self::parse($raw);
		}
		return self::contains(self::$tokens, $room->getToken());
	}

	/** Forget the per-request cache (tests, long-running workers). */
	public static function reset(): void {
		self::$tokens = null;
	}
}

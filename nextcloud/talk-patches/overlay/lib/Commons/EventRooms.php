<?php

declare(strict_types=1);

/**
 * Commons "event rooms": a public main room with N sibling public rooms used as breakouts, usable by
 * guests. Configured by app config `spreed` / `commons_event_rooms`, a JSON object that maps a main room
 * token to an ordered list of sibling tokens:
 *
 *     {"kukhd5h7":["d6zwjtd2","t4e8h7he","g5z96bbj"]}
 *
 * Missing or invalid JSON means the feature is off and Talk behaves as upstream. The parsing and the
 * decisions are pure static functions (tested by tests/php/event-rooms.php without Nextcloud); only
 * configSetFor(), payloadFor() and guestReentry() touch Nextcloud.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Exceptions\ParticipantNotFoundException;
use OCA\Talk\Manager;
use OCA\Talk\Model\Attendee;
use OCA\Talk\Participant;
use OCA\Talk\Room;
use OCA\Talk\Service\ParticipantService;
use OCP\IConfig;
use OCP\Server;

final class EventRooms {
	public const CONFIG_APP = 'spreed';
	public const CONFIG_KEY = 'commons_event_rooms';
	private const TOKEN_REGEX = '/^[a-z0-9]{4,30}$/';

	/** @var ?array<string, list<string>> parsed config of this request: main token => siblings */
	private static ?array $sets = null;

	/**
	 * Parse and validate the raw config value.
	 *
	 * Rules: anything that is not a JSON object turns the feature off. A key must be a token (the route
	 * pattern [a-z0-9]{4,30}); sibling entries that are not tokens, the main token itself and duplicates
	 * are dropped; a token that an earlier set already claimed (as main or sibling) is dropped from a
	 * later set, and a later set whose main is already claimed is dropped whole (first wins); a set with
	 * no sibling left is dropped.
	 *
	 * @return array<string, list<string>> main token => ordered siblings
	 */
	public static function parse(?string $json): array {
		if ($json === null || trim($json) === '') {
			return [];
		}
		try {
			$decoded = json_decode($json, false, 8, JSON_THROW_ON_ERROR);
		} catch (\Throwable) {
			return [];
		}
		if (!is_object($decoded)) {
			return [];
		}

		$claimed = [];
		$sets = [];
		foreach (get_object_vars($decoded) as $main => $siblings) {
			$main = (string)$main;
			if (!self::isToken($main) || isset($claimed[$main]) || !is_array($siblings)) {
				continue;
			}
			$clean = [];
			foreach ($siblings as $sibling) {
				if (!is_string($sibling) || !self::isToken($sibling) || $sibling === $main
					|| isset($claimed[$sibling]) || in_array($sibling, $clean, true)) {
					continue;
				}
				$clean[] = $sibling;
			}
			if ($clean === []) {
				continue;
			}
			$claimed[$main] = true;
			foreach ($clean as $sibling) {
				$claimed[$sibling] = true;
			}
			$sets[$main] = $clean;
		}
		return $sets;
	}

	/**
	 * @param array<string, list<string>> $sets result of parse()
	 * @return ?array{main: string, siblings: list<string>} null when the token is in no set
	 */
	public static function findSet(array $sets, string $token): ?array {
		foreach ($sets as $main => $siblings) {
			$main = (string)$main;
			if ($token === $main || in_array($token, $siblings, true)) {
				return ['main' => $main, 'siblings' => $siblings];
			}
		}
		return null;
	}

	/**
	 * The room list a participant of the set gets: main first, then the siblings in config order.
	 *
	 * @param array{main: string, siblings: list<string>} $set
	 * @param callable(string): ?string $nameLookup room name, or null when the room no longer exists
	 * @return list<array{token: string, name: string, main: bool}>
	 */
	public static function entries(array $set, callable $nameLookup): array {
		$entries = [];
		foreach ([$set['main'], ...$set['siblings']] as $token) {
			$name = $nameLookup($token);
			if ($name === null) {
				continue;
			}
			$entries[] = ['token' => $token, 'name' => $name, 'main' => $token === $set['main']];
		}
		return $entries;
	}

	/**
	 * Pure re-entry decision. True only for a guest-only, event-set-only, attendee-exists match:
	 * the room is in a set, the session names an actor id, and the attendee row found for that id in
	 * this room is a guest with exactly that actor id.
	 *
	 * @param ?array{main: string, siblings: list<string>} $set
	 */
	public static function mayReenter(?array $set, ?string $sessionActorId, ?string $attendeeActorType, ?string $attendeeActorId): bool {
		return $set !== null
			&& $sessionActorId !== null && $sessionActorId !== ''
			&& $attendeeActorType === 'guests'
			&& $attendeeActorId !== null
			&& hash_equals($sessionActorId, $attendeeActorId);
	}

	// ------------------------------------------------------------------ Nextcloud glue

	/** @return ?array{main: string, siblings: list<string>} */
	public static function setFor(string $token): ?array {
		if (self::$sets === null) {
			try {
				$raw = Server::get(IConfig::class)->getAppValue(self::CONFIG_APP, self::CONFIG_KEY, '');
			} catch (\Throwable) {
				$raw = '';
			}
			self::$sets = self::parse($raw);
		}
		return self::findSet(self::$sets, $token);
	}

	/** Forget the per-request cache (tests, long-running workers). */
	public static function reset(): void {
		self::$sets = null;
	}

	/**
	 * The `commonsEventRooms` payload value for a room: [] unless the room is in a set.
	 *
	 * @return list<array{token: string, name: string, main: bool}>
	 */
	public static function payloadFor(Room $room): array {
		$set = self::setFor($room->getToken());
		if ($set === null) {
			return [];
		}
		try {
			$manager = Server::get(Manager::class);
			return self::entries($set, static function (string $token) use ($manager, $room): ?string {
				if ($token === $room->getToken()) {
					return $room->getName();
				}
				try {
					return $manager->getRoomByToken($token)->getName();
				} catch (\Throwable) {
					return null;
				}
			});
		} catch (\Throwable) {
			return [];
		}
	}

	/**
	 * A guest coming back to an event room, who already passed its password earlier in this PHP
	 * session. Returns that guest's existing attendee, or null (= upstream behaviour, password needed).
	 *
	 * Callers must only ask when no user is logged in. $actorIds are the guest actor ids this PHP
	 * session stored after a successful join of this room (only ever written by RoomController::joinRoom
	 * after the password was verified); the attendee row must still exist, belong to this room and be a
	 * `guests` attendee with exactly that actor id, so a removed or banned-and-removed guest is asked
	 * for the password again, and a fresh browser (own PHP session) never has an id to present.
	 *
	 * @param list<string> $actorIds
	 */
	public static function guestReentry(Room $room, array $actorIds, ParticipantService $participants): ?Participant {
		if ($room->getType() !== Room::TYPE_PUBLIC) {
			return null;
		}
		$set = self::setFor($room->getToken());
		if ($set === null) {
			return null;
		}
		foreach ($actorIds as $actorId) {
			if ($actorId === '') {
				continue;
			}
			try {
				$participant = $participants->getParticipantByActor($room, Attendee::ACTOR_GUESTS, $actorId);
			} catch (ParticipantNotFoundException) {
				continue;
			}
			$attendee = $participant->getAttendee();
			if (self::mayReenter($set, $actorId, $attendee->getActorType(), $attendee->getActorId())
				&& $attendee->getRoomId() === $room->getId()) {
				return $participant;
			}
		}
		return null;
	}

	private static function isToken(string $value): bool {
		return preg_match(self::TOKEN_REGEX, $value) === 1;
	}
}

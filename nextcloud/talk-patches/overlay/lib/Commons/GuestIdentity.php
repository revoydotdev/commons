<?php

declare(strict_types=1);

/**
 * Commons 0085: a guest keeps one identity per public room across reloads, tab evictions and app
 * switches, instead of becoming a new guest each time.
 *
 * Upstream ties a guest to the PHP session only. Phones (iOS Safari especially) drop the session cookie
 * when the browser evicts a backgrounded tab, so a guest who switched apps came back as a second guest:
 * the old entry went offline and a new one with the same name appeared ("flaking", 2026-12-10 showcase).
 *
 * After every successful guest join the response carries a per-room cookie `commons_guest_<token>` (30 days,
 * HttpOnly, Secure, path = Nextcloud webroot, refreshed on each join). Its value names the guest's actor
 * id and is HMAC-signed with the instance secret, so it cannot be forged from an actor id that other
 * participants can see. The signature also covers the room's password hash: changing the room password
 * invalidates every outstanding cookie, so a reclaimed guest never bypasses a new password.
 *
 * On a later join with no PHP-session guest, a valid cookie reclaims the existing guest attendee (same
 * actor id, display name, lobby admission and chat history) unless that actor is banned. Pure functions
 * (cookieName, sign, verify) are tested without Nextcloud by tests/php/guest-identity.php; only
 * reclaim() and attachCookie() touch Nextcloud.
 */

namespace OCA\Talk\Commons;

use OCA\Talk\Exceptions\ParticipantNotFoundException;
use OCA\Talk\Model\Attendee;
use OCA\Talk\Participant;
use OCA\Talk\Room;
use OCA\Talk\Service\BanService;
use OCA\Talk\Service\ParticipantService;
use OCP\AppFramework\Http\Response;
use OCP\IConfig;
use OCP\IRequest;
use OCP\Server;

final class GuestIdentity {
	public const COOKIE_PREFIX = 'commons_guest_';
	public const TTL_SECONDS = 30 * 24 * 3600;
	/** clock skew tolerated for an issued-at in the future */
	private const SKEW_SECONDS = 300;
	private const TOKEN_REGEX = '/^[a-z0-9]{4,30}$/';
	/** upstream sets a guest's actor id to sha1(first session id) right after creating it */
	private const ACTOR_REGEX = '/^[0-9a-f]{40}$/';
	private const VERSION = 'commons-guest-v1';

	public const RECLAIM_NONE = 'none';
	public const RECLAIM_OK = 'ok';
	public const RECLAIM_BANNED = 'banned';

	public static function cookieName(string $roomToken): ?string {
		return preg_match(self::TOKEN_REGEX, $roomToken) === 1 ? self::COOKIE_PREFIX . $roomToken : null;
	}

	public static function sign(string $secret, string $roomToken, string $actorId, string $passwordHash, int $issuedAt): ?string {
		if ($secret === '' || self::cookieName($roomToken) === null || preg_match(self::ACTOR_REGEX, $actorId) !== 1 || $issuedAt <= 0) {
			return null;
		}
		return $actorId . '.' . $issuedAt . '.' . self::mac($secret, $roomToken, $actorId, $passwordHash, $issuedAt);
	}

	/**
	 * @return ?string the actor id when the value is a valid, unexpired signature for this room and password
	 */
	public static function verify(string $secret, string $roomToken, ?string $value, string $passwordHash, int $now): ?string {
		if ($secret === '' || $value === null || $value === '' || strlen($value) > 200 || self::cookieName($roomToken) === null) {
			return null;
		}
		$parts = explode('.', $value);
		if (count($parts) !== 3) {
			return null;
		}
		[$actorId, $issuedRaw, $mac] = $parts;
		if (preg_match(self::ACTOR_REGEX, $actorId) !== 1 || preg_match('/^[1-9][0-9]{0,11}$/', $issuedRaw) !== 1) {
			return null;
		}
		$issuedAt = (int)$issuedRaw;
		if ($issuedAt > $now + self::SKEW_SECONDS || $now - $issuedAt > self::TTL_SECONDS) {
			return null;
		}
		if (!hash_equals(self::mac($secret, $roomToken, $actorId, $passwordHash, $issuedAt), $mac)) {
			return null;
		}
		return $actorId;
	}

	private static function mac(string $secret, string $roomToken, string $actorId, string $passwordHash, int $issuedAt): string {
		return hash_hmac('sha256', self::VERSION . '|' . $roomToken . '|' . $actorId . '|' . $issuedAt . '|' . hash('sha256', $passwordHash), $secret);
	}

	private static function secret(): string {
		return Server::get(IConfig::class)->getSystemValueString('secret', '');
	}

	/**
	 * Find the guest attendee a valid cookie names. Public, non-federated rooms only.
	 *
	 * @return array{0: string, 1: ?Participant} [RECLAIM_*, participant when RECLAIM_OK]
	 */
	public static function reclaim(Room $room, IRequest $request, ParticipantService $participants, BanService $bans): array {
		// Fails open: any unexpected error means upstream behaviour (a new guest), never a refused join.
		try {
			return self::reclaimUnsafe($room, $request, $participants, $bans);
		} catch (\Throwable $e) {
			self::logFailure('reclaim', $e);
			return [self::RECLAIM_NONE, null];
		}
	}

	private static function reclaimUnsafe(Room $room, IRequest $request, ParticipantService $participants, BanService $bans): array {
		if ($room->getType() !== Room::TYPE_PUBLIC || $room->isFederatedConversation()) {
			return [self::RECLAIM_NONE, null];
		}
		$name = self::cookieName($room->getToken());
		if ($name === null) {
			return [self::RECLAIM_NONE, null];
		}
		$actorId = self::verify(self::secret(), $room->getToken(), $request->getCookie($name), $room->getPassword(), time());
		if ($actorId === null) {
			return [self::RECLAIM_NONE, null];
		}
		if ($bans->isActorBanned($room, Attendee::ACTOR_GUESTS, $actorId)) {
			return [self::RECLAIM_BANNED, null];
		}
		try {
			$participant = $participants->getParticipantByActor($room, Attendee::ACTOR_GUESTS, $actorId);
		} catch (ParticipantNotFoundException) {
			return [self::RECLAIM_NONE, null];
		}
		$attendee = $participant->getAttendee();
		if ($attendee->getRoomId() !== $room->getId() || $attendee->getActorType() !== Attendee::ACTOR_GUESTS
			|| !$participant->isGuest()) {
			return [self::RECLAIM_NONE, null];
		}
		return [self::RECLAIM_OK, $participant];
	}

	/** Issue or refresh the cookie after a successful guest join. Fails open, like reclaim(). */
	public static function attachCookie(Response $response, Room $room, Participant $participant): void {
		try {
			self::attachCookieUnsafe($response, $room, $participant);
		} catch (\Throwable $e) {
			self::logFailure('attachCookie', $e);
		}
	}

	private static function logFailure(string $where, \Throwable $e): void {
		try {
			Server::get(\Psr\Log\LoggerInterface::class)->warning('Commons 0085 GuestIdentity::' . $where . ' failed; continuing as upstream', ['exception' => $e, 'app' => 'spreed']);
		} catch (\Throwable) {
		}
	}

	private static function attachCookieUnsafe(Response $response, Room $room, Participant $participant): void {
		if ($room->getType() !== Room::TYPE_PUBLIC || $room->isFederatedConversation() || !$participant->isGuest()) {
			return;
		}
		$attendee = $participant->getAttendee();
		if ($attendee->getActorType() !== Attendee::ACTOR_GUESTS) {
			return;
		}
		$name = self::cookieName($room->getToken());
		$now = time();
		$value = self::sign(self::secret(), $room->getToken(), $attendee->getActorId(), $room->getPassword(), $now);
		if ($name === null || $value === null) {
			return;
		}
		$response->addCookie($name, $value, (new \DateTime())->setTimestamp($now + self::TTL_SECONDS), 'Lax');
	}
}

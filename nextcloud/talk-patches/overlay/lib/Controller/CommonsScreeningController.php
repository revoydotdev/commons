<?php

declare(strict_types=1);

/**
 * Commons screening backend (patch 0064): OCS API between the "Screen a film" dialog and the
 * `commons-screening` service (contract: docs/plans/talk-screening-backend.md). Every endpoint except
 * `source` needs a signed-in moderator/owner of the room, or a global admin; `source` is fetched by the
 * service itself and is authorised by its HMAC signature only.
 */

namespace OCA\Talk\Controller;

use OCA\Talk\Exceptions\ParticipantNotFoundException;
use OCA\Talk\Exceptions\RoomNotFoundException;
use OCA\Talk\Commons\ScreeningBackend;
use OCA\Talk\Commons\ScreeningRooms;
use OCA\Talk\Commons\ScreeningStreamResponse;
use OCA\Talk\Manager;
use OCA\Talk\Model\Attendee;
use OCA\Talk\Participant;
use OCA\Talk\Room;
use OCA\Talk\Service\ParticipantService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\ApiRoute;
use OCP\AppFramework\Http\Attribute\BruteForceProtection;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\OpenAPI;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\Response;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\Http\Client\IClientService;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\IUserManager;
use Psr\Log\LoggerInterface;

#[OpenAPI(scope: OpenAPI::SCOPE_IGNORE)]
class CommonsScreeningController extends AEnvironmentAwareOCSController {
	private const TOKEN = '[a-z0-9]{4,30}';
	private const ID = '[A-Za-z0-9_-]{1,128}';

	public function __construct(
		string $appName,
		IRequest $request,
		private readonly Manager $manager,
		private readonly ParticipantService $participantService,
		private readonly IRootFolder $rootFolder,
		private readonly IUserManager $userManager,
		private readonly IClientService $clientService,
		private readonly IURLGenerator $urlGenerator,
		private readonly ITimeFactory $timeFactory,
		private readonly LoggerInterface $logger,
		private readonly ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	/**
	 * Prepare (encode, or find the cached encode of) a file the current user picked.
	 */
	#[NoAdminRequired]
	#[ApiRoute(verb: 'POST', url: '/api/{apiVersion}/commons-screening/{token}/media', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN])]
	public function prepareMedia(string $token, int $fileId): DataResponse {
		[$room, $config, $error] = $this->authorise($token);
		if ($error !== null) {
			return $error;
		}
		$node = $fileId > 0 ? $this->rootFolder->getUserFolder((string)$this->userId)->getFirstNodeById($fileId) : null;
		if (!$node instanceof File || !$node->isReadable()) {
			return $this->error('file_not_found', 'That file could not be found, or you cannot open it.');
		}
		if ($node->getSize() <= 0) {
			return $this->error('unsupported_file', 'That file is empty.');
		}
		$query = ScreeningBackend::signSource($config['secret'], $fileId, (string)$this->userId, $this->timeFactory->getTime());
		$url = $this->urlGenerator->getAbsoluteURL('/ocs/v2.php/apps/spreed/api/v1/commons-screening/source') . '?' . http_build_query($query);
		return $this->forward($config, 'POST', '/api/v1/media', ['source' => [
			'url' => $url,
			'name' => $node->getName(),
			'size' => $node->getSize(),
			'fileId' => $fileId,
			'etag' => $node->getEtag(),
		]]);
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/{apiVersion}/commons-screening/{token}/media/{mediaId}', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN, 'mediaId' => self::ID])]
	public function getMedia(string $token, string $mediaId): DataResponse {
		[, $config, $error] = $this->authorise($token);
		return $error ?? $this->forward($config, 'GET', '/api/v1/media/' . rawurlencode($mediaId));
	}

	/**
	 * The 360p preview for the admin's own player. A <video> cannot send the OCS header, hence no CSRF check;
	 * it is a read-only GET for a moderator of the room.
	 */
	#[NoAdminRequired]
	#[NoCSRFRequired]
	#[ApiRoute(verb: 'GET', url: '/api/{apiVersion}/commons-screening/{token}/media/{mediaId}/preview', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN, 'mediaId' => self::ID])]
	public function preview(string $token, string $mediaId): Response {
		[, $config, $error] = $this->authorise($token);
		if ($error !== null) {
			return $error;
		}
		$body = '';
		$h = ScreeningBackend::checksumHeaders($config['secret'], $body);
		$headers = [ScreeningBackend::HEADER_RANDOM => $h['random'], ScreeningBackend::HEADER_CHECKSUM => $h['checksum']];
		$range = $this->request->getHeader('Range');
		if ($range !== '') {
			$headers['Range'] = $range;
		}
		try {
			$response = $this->clientService->newClient()->get($config['url'] . '/api/v1/media/' . rawurlencode($mediaId) . '/preview', [
				'headers' => $headers,
				'stream' => true,
				'http_errors' => false,
				'timeout' => 0,
				'connect_timeout' => 10,
				'nextcloud' => ['allow_local_address' => true],
			]);
		} catch (\Throwable $e) {
			$this->logger->warning('Commons screening: preview request failed', ['exception' => $e]);
			return $this->error('backend_unreachable', 'The screening service did not answer.');
		}
		$status = $response->getStatusCode();
		$stream = $response->getBody();
		if (($status !== Http::STATUS_OK && $status !== Http::STATUS_PARTIAL_CONTENT) || !is_resource($stream)) {
			return $this->error('not_found', 'There is no preview for this film yet.');
		}
		$length = $response->getHeader('Content-Length');
		$out = new ScreeningStreamResponse($stream, $length !== '' ? (int)$length : null, $status);
		$out->addHeader('Content-Type', 'video/webm');
		$out->addHeader('Accept-Ranges', 'bytes');
		$out->addHeader('Cache-Control', 'private, no-store');
		foreach (['Content-Length', 'Content-Range'] as $name) {
			if (($v = $response->getHeader($name)) !== '') {
				$out->addHeader($name, $v);
			}
		}
		return $out;
	}

	/**
	 * Start a screening: the service account joins the room's running call and waits for "start".
	 */
	#[NoAdminRequired]
	#[ApiRoute(verb: 'POST', url: '/api/{apiVersion}/commons-screening/{token}/screenings', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN])]
	public function createScreening(string $token, string $mediaId, int $countdownSeconds = 5): DataResponse {
		[$room, $config, $error] = $this->authorise($token);
		if ($error !== null) {
			return $error;
		}
		if (!ScreeningBackend::isValidId($mediaId)) {
			return $this->error('not_found', 'Unknown film.');
		}
		if (!$room->getActiveSince() instanceof \DateTimeInterface) {
			return $this->error('no_active_call', 'Start the call first, then screen the film.');
		}
		$accountError = $this->ensureServiceParticipant($room, $config['uid']);
		if ($accountError !== null) {
			return $accountError;
		}
		return $this->forward($config, 'POST', '/api/v1/screenings', [
			'roomToken' => $room->getToken(),
			'mediaId' => $mediaId,
			'countdownSeconds' => max(0, min(10, $countdownSeconds)),
		]);
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/{apiVersion}/commons-screening/{token}/screenings', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN])]
	public function listScreenings(string $token): DataResponse {
		[$room, $config, $error] = $this->authorise($token);
		return $error ?? $this->forward($config, 'GET', '/api/v1/screenings?roomToken=' . rawurlencode($room->getToken()));
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/{apiVersion}/commons-screening/{token}/screenings/{screeningId}', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN, 'screeningId' => self::ID])]
	public function getScreening(string $token, string $screeningId): DataResponse {
		[$room, $config, $error] = $this->authorise($token);
		return $error ?? $this->forwardForRoom($config, $room, 'GET', '/api/v1/screenings/' . rawurlencode($screeningId));
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'POST', url: '/api/{apiVersion}/commons-screening/{token}/screenings/{screeningId}/control', requirements: ['apiVersion' => '(v1)', 'token' => self::TOKEN, 'screeningId' => self::ID])]
	public function control(string $token, string $screeningId, string $action, ?float $positionSeconds = null): DataResponse {
		[$room, $config, $error] = $this->authorise($token);
		if ($error !== null) {
			return $error;
		}
		if (!in_array($action, ScreeningBackend::ACTIONS, true)) {
			return $this->error('bad_action', 'Unknown action.');
		}
		// The screening must belong to this room: a moderator here cannot steer another room's film.
		$check = $this->forwardForRoom($config, $room, 'GET', '/api/v1/screenings/' . rawurlencode($screeningId));
		if ($check->getStatus() !== Http::STATUS_OK) {
			return $check;
		}
		$body = ['action' => $action];
		if ($action === 'seek') {
			$body['positionSeconds'] = max(0.0, (float)$positionSeconds);
		}
		return $this->forward($config, 'POST', '/api/v1/screenings/' . rawurlencode($screeningId) . '/control', $body);
	}

	/**
	 * The picked file, for the screening service. No login: the HMAC signature (issued by prepareMedia for
	 * one file of one user, valid 6 hours) is the authorisation.
	 */
	#[PublicPage]
	#[NoCSRFRequired]
	#[BruteForceProtection(action: 'commonsScreeningSource')]
	#[ApiRoute(verb: 'GET', url: '/api/{apiVersion}/commons-screening/source', requirements: ['apiVersion' => '(v1)'])]
	public function source(int $fileId = 0, string $uid = '', int $exp = 0, string $sig = ''): Response {
		$config = ScreeningBackend::config();
		if (!ScreeningBackend::isEnabled($config)
			|| !ScreeningBackend::verifySource($config['secret'], $fileId, $uid, $exp, $sig, $this->timeFactory->getTime())) {
			$response = new DataResponse(['error' => ['code' => 'not_allowed', 'message' => '']], Http::STATUS_FORBIDDEN);
			$response->throttle(['fileId' => $fileId]);
			return $response;
		}
		try {
			$node = $this->rootFolder->getUserFolder($uid)->getFirstNodeById($fileId);
		} catch (\Throwable) {
			$node = null;
		}
		if (!$node instanceof File) {
			return new DataResponse(['error' => ['code' => 'file_not_found', 'message' => '']], Http::STATUS_NOT_FOUND);
		}
		$size = (int)$node->getSize();
		$range = ScreeningBackend::parseRange($this->request->getHeader('Range') ?: null, $size);
		if ($range === [-1, -1]) {
			$response = new DataResponse(null, Http::STATUS_REQUEST_RANGE_NOT_SATISFIABLE);
			$response->addHeader('Content-Range', 'bytes */' . $size);
			return $response;
		}
		$handle = $node->fopen('r');
		if (!is_resource($handle)) {
			return new DataResponse(['error' => ['code' => 'file_not_found', 'message' => '']], Http::STATUS_NOT_FOUND);
		}
		[$first, $last] = $range ?? [0, $size - 1];
		if ($first > 0 && fseek($handle, $first) !== 0) {
			// Not seekable (e.g. some external storages): skip forward by reading.
			$skip = $first;
			while ($skip > 0 && !feof($handle)) {
				$skip -= strlen((string)fread($handle, min(1048576, $skip)));
			}
		}
		$length = $last - $first + 1;
		$out = new ScreeningStreamResponse($handle, $length, $range === null ? Http::STATUS_OK : Http::STATUS_PARTIAL_CONTENT);
		$out->addHeader('Content-Type', 'application/octet-stream');
		$out->addHeader('Content-Length', (string)$length);
		$out->addHeader('Accept-Ranges', 'bytes');
		$out->addHeader('Cache-Control', 'private, no-store');
		if ($range !== null) {
			$out->addHeader('Content-Range', 'bytes ' . $first . '-' . $last . '/' . $size);
		}
		return $out;
	}

	// ------------------------------------------------------------------ helpers

	/**
	 * @return array{0: ?Room, 1: array{url: string, secret: string, uid: string}, 2: ?DataResponse}
	 */
	private function authorise(string $token): array {
		$config = ScreeningBackend::config();
		if (!ScreeningBackend::isEnabled($config)) {
			return [null, $config, $this->error('not_configured', 'Film screening is not set up on this server.')];
		}
		try {
			$room = $this->manager->getRoomByToken($token);
		} catch (RoomNotFoundException) {
			return [null, $config, $this->error('not_found', 'Conversation not found.')];
		}
		$isModerator = false;
		if ($this->userId !== null) {
			try {
				$participant = $this->participantService->getParticipant($room, $this->userId, false);
				$isModerator = $participant->hasModeratorPermissions(false);
			} catch (ParticipantNotFoundException) {
			}
		}
		$deny = ScreeningBackend::denyReason(
			$this->userId !== null,
			$room->getType(),
			ScreeningRooms::isScreening($room),
			$isModerator,
			ScreeningBackend::isAdmin($this->userId),
		);
		if ($deny !== null) {
			$message = match ($deny) {
				'unsupported_room' => 'Films can be screened in group and public conversations only.',
				'not_screening_room' => 'Film screening is not switched on for this conversation.',
				default => 'Only admins and moderators of this conversation can screen a film.',
			};
			return [$room, $config, $this->error($deny, $message)];
		}
		return [$room, $config, null];
	}

	/**
	 * The service account must be in the room and allowed to join the call and share a screen.
	 */
	private function ensureServiceParticipant(Room $room, string $uid): ?DataResponse {
		$user = $this->userManager->get($uid);
		if ($user === null) {
			return $this->error('service_account_missing', 'The screening account "' . $uid . '" does not exist yet. Ask the server admin to create it.');
		}
		try {
			$participant = $this->participantService->getParticipantByActor($room, Attendee::ACTOR_USERS, $uid);
		} catch (ParticipantNotFoundException) {
			$this->participantService->addUsers($room, [[
				'actorType' => Attendee::ACTOR_USERS,
				'actorId' => $uid,
				'displayName' => $user->getDisplayName(),
				'participantType' => Participant::USER,
			]]);
			try {
				$participant = $this->participantService->getParticipantByActor($room, Attendee::ACTOR_USERS, $uid);
			} catch (ParticipantNotFoundException) {
				return $this->error('service_account_not_allowed', 'The screening account could not be added to this conversation.');
			}
		}
		$need = Attendee::PERMISSIONS_CALL_JOIN | Attendee::PERMISSIONS_PUBLISH_SCREEN | Attendee::PERMISSIONS_LOBBY_IGNORE;
		if (!$participant->hasModeratorPermissions() && ($participant->getPermissions() & $need) !== $need) {
			try {
				$this->participantService->updatePermissions($room, $participant, Attendee::PERMISSIONS_MODIFY_ADD, $need);
				$participant = $this->participantService->getParticipantByActor($room, Attendee::ACTOR_USERS, $uid);
			} catch (\Throwable $e) {
				$this->logger->warning('Commons screening: could not grant the screening account its permissions', ['exception' => $e]);
			}
		}
		// Project tier enforcement (0016) can still override attendee permissions; say so instead of failing later.
		if (!$participant->hasModeratorPermissions() && ($participant->getPermissions() & Attendee::PERMISSIONS_PUBLISH_SCREEN) === 0) {
			return $this->error('service_account_not_allowed', 'The screening account is not allowed to share its screen in this conversation.');
		}
		return null;
	}

	/**
	 * Like forward(), but a screening of another room is reported as not found.
	 *
	 * @param array{url: string, secret: string, uid: string} $config
	 */
	private function forwardForRoom(array $config, Room $room, string $method, string $path): DataResponse {
		$response = $this->forward($config, $method, $path);
		$data = $response->getData();
		if ($response->getStatus() === Http::STATUS_OK && (($data['roomToken'] ?? null) !== $room->getToken())) {
			return $this->error('not_found', 'That screening is not running in this conversation.');
		}
		return $response;
	}

	/**
	 * One signed JSON request to the service; its JSON answer (or error) becomes the OCS data.
	 *
	 * @param array{url: string, secret: string, uid: string} $config
	 */
	private function forward(array $config, string $method, string $path, ?array $json = null): DataResponse {
		$body = $json === null ? '' : json_encode($json, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
		$h = ScreeningBackend::checksumHeaders($config['secret'], $body);
		$options = [
			'headers' => [
				ScreeningBackend::HEADER_RANDOM => $h['random'],
				ScreeningBackend::HEADER_CHECKSUM => $h['checksum'],
				'Accept' => 'application/json',
			],
			'http_errors' => false,
			'timeout' => 20,
			'nextcloud' => ['allow_local_address' => true],
		];
		if ($json !== null) {
			$options['headers']['Content-Type'] = 'application/json';
			$options['body'] = $body;
		}
		try {
			$client = $this->clientService->newClient();
			$response = $method === 'POST' ? $client->post($config['url'] . $path, $options) : $client->get($config['url'] . $path, $options);
			$status = $response->getStatusCode();
			$raw = (string)$response->getBody();
		} catch (\Throwable $e) {
			$this->logger->warning('Commons screening: request to the screening service failed', ['exception' => $e]);
			$status = 0;
			$raw = '';
		}
		try {
			$decoded = $raw === '' ? null : json_decode($raw, true, 32, JSON_THROW_ON_ERROR);
		} catch (\JsonException) {
			$decoded = null;
		}
		if ($status >= 200 && $status < 300 && is_array($decoded)) {
			return new DataResponse($decoded);
		}
		$error = ScreeningBackend::serviceError($status, $decoded);
		return new DataResponse(['error' => $error], $status >= 400 && $status < 500 ? $status : ScreeningBackend::statusFor($error['code']));
	}

	private function error(string $code, string $message): DataResponse {
		return new DataResponse(['error' => ['code' => $code, 'message' => $message]], ScreeningBackend::statusFor($code));
	}
}

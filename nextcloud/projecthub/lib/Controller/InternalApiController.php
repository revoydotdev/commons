<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Service\InternalHmac;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\DataResponse;
use OCP\IAppConfig;
use OCP\ICacheFactory;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * The guard shared by ProjectHub's loopback APIs (spec project-notifications
 * §4, §5.5). Moved here unchanged from NotifyInternalController so the
 * reply-by-email endpoint can use the same five gates with its own,
 * separately rotated secret and its own kill switch:
 *
 *   1. peer is loopback (both REMOTE_ADDR and the proxy-resolved address);
 *   2. the app config secret named by secretKey() (>= 32 bytes) is set;
 *   3. X-ProjectHub-Timestamp within 120 s and X-ProjectHub-Signature =
 *      HMAC-SHA256(secret, "<timestamp>.<raw body>"), compared in constant time;
 *   4. the signature has not been seen before (shared cache, REPLAY_TTL);
 *   5. mode() is not 'off' (each subclass defaults to off): 503 otherwise.
 *
 * Request parameters are read only from the verified raw body, never from
 * IRequest's own parsing. Secrets and bodies are never logged.
 */
abstract class InternalApiController extends Controller {

    private const CACHE_PREFIX = 'projecthub-internal';

    public function __construct(
        string $appName,
        IRequest $request,
        protected IAppConfig $appConfig,
        protected ICacheFactory $cacheFactory,
        protected LoggerInterface $logger,
    ) {
        parent::__construct($appName, $request);
    }

    /** App config key (app projecthub) holding this API's HMAC secret. */
    abstract protected function secretKey(): string;

    /** This API's kill switch; 'off' answers 503 after authentication. */
    abstract protected function mode(): string;

    /**
     * All five gates. Returns the refusal, or null with $body set to the
     * decoded verified body (an empty body decodes to []).
     */
    protected function guard(?array &$body): ?DataResponse {
        $peer = $this->peerAddresses();
        foreach ($peer as $ip) {
            if (!InternalHmac::isLoopback($ip)) {
                $this->logger->warning('projecthub: internal API refused a non-loopback peer');
                return new DataResponse(['error' => 'forbidden'], Http::STATUS_FORBIDDEN);
            }
        }
        $secret = $this->appConfig->getValueString('projecthub', $this->secretKey(), '');
        if (!InternalHmac::configured($secret)) {
            return new DataResponse(['error' => 'not_configured'], Http::STATUS_SERVICE_UNAVAILABLE);
        }
        $raw = $this->rawBody();
        $sig = $this->request->getHeader(InternalHmac::HEADER_SIGNATURE);
        $verdict = InternalHmac::verify($secret, $this->request->getHeader(InternalHmac::HEADER_TIMESTAMP), $sig, $raw, time());
        if ($verdict !== InternalHmac::OK) {
            $this->logger->info('projecthub: internal API auth refused: ' . $verdict);
            return new DataResponse(['error' => 'unauthorized'], Http::STATUS_UNAUTHORIZED);
        }
        if (!$this->firstUse($sig)) {
            $this->logger->warning('projecthub: internal API refused a replayed signature');
            return new DataResponse(['error' => 'unauthorized'], Http::STATUS_UNAUTHORIZED);
        }
        if ($this->mode() === 'off') {
            return new DataResponse(['error' => 'disabled', 'mode' => 'off'], Http::STATUS_SERVICE_UNAVAILABLE);
        }
        if ($raw === '') {
            $body = [];
            return null;
        }
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            return new DataResponse(['error' => 'bad_json'], Http::STATUS_BAD_REQUEST);
        }
        $body = $decoded;
        return null;
    }

    /** Record the signature; false when it was already used inside REPLAY_TTL. */
    private function firstUse(string $signature): bool {
        $cache = $this->cacheFactory->isAvailable()
            ? $this->cacheFactory->createDistributed(self::CACHE_PREFIX)
            : $this->cacheFactory->createLocal(self::CACHE_PREFIX);
        return (bool)$cache->add(InternalHmac::replayKey($signature), 1, InternalHmac::REPLAY_TTL);
    }

    /** @return list<string> the socket peer and the trusted-proxy-resolved address; both must be loopback */
    private function peerAddresses(): array {
        $out = [$this->request->getRemoteAddress()];
        try {
            $out[] = (string)($this->request->server['REMOTE_ADDR'] ?? '');
        } catch (\Throwable) {
            $out[] = '';
        }
        return $out;
    }

    protected function rawBody(): string {
        $raw = file_get_contents('php://input');
        return is_string($raw) ? $raw : '';
    }

    protected function run(callable $fn): DataResponse {
        try {
            return new DataResponse($fn());
        } catch (\Throwable $e) {
            $this->logger->error('projecthub: internal API failed: ' . $e->getMessage(), ['exception' => $e]);
            return new DataResponse(['error' => 'failed'], Http::STATUS_INTERNAL_SERVER_ERROR);
        }
    }

    /** A plausible Nextcloud uid, or null. */
    public static function uid(mixed $v): ?string {
        if (!is_string($v) || $v === '' || strlen($v) > 64 || preg_match('/[\x00-\x1F\x7F]/', $v) === 1) {
            return null;
        }
        return $v;
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;
use OCP\IURLGenerator;

/**
 * The one place that turns a Nextcloud route into a link for an email.
 *
 * The internal notify/reply calls arrive on 127.0.0.1 with a Host header, so
 * anything derived from the request (linkToRouteAbsolute, getAbsoluteURL)
 * yields the wrong host. And `www` redirects cross-host to the apex, where
 * clients drop auth headers, so emails must never carry it. Routes are
 * therefore generated host-free (linkToRoute: webroot + path) and joined to
 * a fixed public base, https://example.org, overridable with
 * app config `public_base_url` (www is stripped even there).
 */
class PublicLinks {

    public const DEFAULT_BASE = 'https://example.org';
    public const BASE_KEY = 'public_base_url';
    private const APP = 'projecthub';

    public function __construct(
        private IURLGenerator $url,
        private IConfig $config,
    ) {
    }

    /** https origin without trailing slash and without a www label; the default when unusable. */
    public static function normalizeBase(string $raw): string {
        $raw = rtrim(trim($raw), '/');
        if (preg_match('#^https://([a-z0-9-]+(?:\.[a-z0-9-]+)+)(:\d{1,5})?$#i', $raw, $m) !== 1) {
            return self::DEFAULT_BASE;
        }
        $host = strtolower($m[1]);
        if (str_starts_with($host, 'www.')) {
            $host = substr($host, 4);
        }
        return 'https://' . $host . ($m[2] ?? '');
    }

    /**
     * A path, or an absolute URL whose host must not be trusted, re-rooted
     * on $base. Path, query and fragment are kept.
     */
    public static function onBase(string $urlOrPath, string $base): string {
        if (preg_match('#^[a-z][a-z0-9+.-]*://#i', $urlOrPath) === 1) {
            $parts = parse_url($urlOrPath);
            $urlOrPath = ($parts['path'] ?? '/')
                . (isset($parts['query']) ? '?' . $parts['query'] : '')
                . (isset($parts['fragment']) ? '#' . $parts['fragment'] : '');
        }
        return $base . '/' . ltrim($urlOrPath, '/');
    }

    public function base(): string {
        return self::normalizeBase($this->config->getAppValue(self::APP, self::BASE_KEY, ''));
    }

    /** Public link for a path (webroot included) or an already absolute URL. */
    public function absolute(string $urlOrPath): string {
        return self::onBase($urlOrPath, $this->base());
    }

    /**
     * Public link to a named route; $fallbackPath is relative to the Nextcloud
     * root (e.g. /index.php/call/x) and used when the route is not registered.
     *
     * @param array<string, mixed> $params
     */
    public function route(string $name, string $fallbackPath, array $params = []): string {
        try {
            return $this->absolute($this->url->linkToRoute($name, $params));
        } catch (\Throwable) {
            $webroot = class_exists('OC', false) ? (string)\OC::$WEBROOT : '';
            return $this->absolute($webroot . $fallbackPath);
        }
    }

    public function projectUrl(int $id): string {
        return $this->route('projecthub.project.show', '/index.php/apps/projecthub/p/' . $id, ['id' => $id]);
    }

    public function postUrl(int $projectId, int $postId): string {
        return $this->projectUrl($projectId) . '/board/' . $postId;
    }

    public function chatUrl(string $token): string {
        return $this->route('spreed.Page.showCall', '/index.php/call/' . rawurlencode($token), ['token' => $token]);
    }
}

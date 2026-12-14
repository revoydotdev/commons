<?php
// PublicLinks: every emailed link is rooted on the apex host, whatever the
// request host is. Prints JSON; driven by tests/public-links.test.mjs.
declare(strict_types=1);

namespace OCP {
    interface IURLGenerator {
        public function linkToRoute(string $routeName, array $arguments = []): string;
        public function linkToRouteAbsolute(string $routeName, array $arguments = []): string;
    }
    interface IConfig {
        public function getAppValue(string $appName, string $key, string $default = ''): string;
    }
}

namespace {
    require __DIR__ . '/../../lib/Service/PublicLinks.php';

    use OCA\ProjectHub\Service\PublicLinks as L;

    // Behaves like Nextcloud on the loopback call: absolute links carry the
    // request host (127.0.0.1) and, in the www case, the www host.
    final class FakeUrls implements \OCP\IURLGenerator {
        public function __construct(private string $requestHost, private bool $knownRoutes = true) {
        }
        public function linkToRoute(string $routeName, array $arguments = []): string {
            if (!$this->knownRoutes) {
                throw new \RuntimeException('no route');
            }
            return match ($routeName) {
                'projecthub.project.show' => '/cloud/index.php/apps/projecthub/p/' . $arguments['id'],
                'spreed.Page.showCall' => '/cloud/index.php/call/' . $arguments['token'],
                'deck.page.index' => '/cloud/index.php/apps/deck/',
                default => throw new \RuntimeException('no route'),
            };
        }
        public function linkToRouteAbsolute(string $routeName, array $arguments = []): string {
            return 'https://' . $this->requestHost . $this->linkToRoute($routeName, $arguments);
        }
    }
    final class FakeConfig implements \OCP\IConfig {
        public function __construct(private string $base = '') {
        }
        public function getAppValue(string $appName, string $key, string $default = ''): string {
            return $appName === 'projecthub' && $key === 'public_base_url' ? $this->base : $default;
        }
    }

    $hosts = ['127.0.0.1:8080', 'www.example.org', 'example.org'];
    $perHost = [];
    foreach ($hosts as $host) {
        $l = new L(new FakeUrls($host), new FakeConfig());
        $perHost[$host] = [
            'project' => $l->projectUrl(7),
            'post' => $l->postUrl(7, 42),
            'chat' => $l->chatUrl('abc123'),
            'route' => $l->route('deck.page.index', '/index.php/apps/deck/'),
        ];
    }
    $unknown = new L(new FakeUrls('127.0.0.1', false), new FakeConfig());

    echo json_encode([
        'perHost' => $perHost,
        'fallback' => [
            'project' => $unknown->projectUrl(9),
            'route' => $unknown->route('calendar.view.index', '/index.php/apps/calendar/'),
            'chat' => $unknown->chatUrl('a b'),
        ],
        'configured' => [
            (new L(new FakeUrls('127.0.0.1'), new FakeConfig('https://example.org/')))->projectUrl(1),
            (new L(new FakeUrls('127.0.0.1'), new FakeConfig('https://www.example.org')))->projectUrl(1),
            (new L(new FakeUrls('127.0.0.1'), new FakeConfig('http://insecure.example')))->projectUrl(1),
            (new L(new FakeUrls('127.0.0.1'), new FakeConfig('garbage')))->projectUrl(1),
        ],
        'normalize' => array_map([L::class, 'normalizeBase'], [
            '', 'https://example.org', 'https://www.example.org/', 'HTTPS://WWW.Example.ORG',
            'https://example.org/path', 'http://example.org', 'https://localhost', 'https://www.example.org:8443',
        ]),
        'onBase' => [
            L::onBase('https://127.0.0.1:8080/cloud/x?a=1#f', 'https://a.org'),
            L::onBase('/cloud/x', 'https://a.org'),
            L::onBase('cloud/x', 'https://a.org'),
            L::onBase('https://www.a.org', 'https://a.org'),
        ],
        'defaultBase' => L::DEFAULT_BASE,
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";
}

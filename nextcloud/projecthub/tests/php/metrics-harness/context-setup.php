<?php
// Builds the real ContextService over the fake Nextcloud surface in fake-nc.php, for the
// lookup scenarios in tests/php/metrics/context-lookup-*.php. Loaded only by those scenarios.
declare(strict_types=1);

namespace {
    require_once __DIR__ . '/fake-nc.php';
    require_once __DIR__ . '/../../../lib/Service/GlobalAdmins.php';
    require_once __DIR__ . '/../../../lib/Service/CollectivesAdapter.php';
    require_once __DIR__ . '/../../../lib/Service/ResourceResolver.php';
    require_once __DIR__ . '/../../../lib/Service/ContextService.php';
}

namespace OCA\ProjectHub\Service {
    // Type-hint-only stand-ins: ContextService's lookup() never calls them.
    class ProjectDataService {}
    class MembersService {}
}

namespace Harness {

use OCA\ProjectHub\Service\CollectivesAdapter;
use OCA\ProjectHub\Service\ContextService;
use OCA\ProjectHub\Service\ResourceResolver;

/** A ContextService whose user is in all 50 seeded collectives. */
function contextService(array $config = []): ContextService {
    Data::seed(50);
    $collectives = [];
    for ($i = 1; $i <= 50; $i++) {
        $collectives[] = new Collective($i, "Group $i");
    }
    \OCP\Server::$services[\OCA\Collectives\Service\CollectiveService::class] = new CollectiveService($collectives);
    $resolver = new ResourceResolver(new Db(), new Config($config));
    $adapter = new CollectivesAdapter(new class implements \OCP\IUserManager {}, new class implements \OCP\IGroupManager {}, $resolver, new Url(), new Log());
    return new ContextService($adapter, $resolver, new \OCA\ProjectHub\Service\ProjectDataService(), new Url(), new Config($config), new \OCA\ProjectHub\Service\MembersService());
}

}

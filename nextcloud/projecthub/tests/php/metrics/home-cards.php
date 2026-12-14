<?php
// php.home.cards: HomeController::buildCards for a viewer in 50 collectives (the project home page
// build). Calls the private builder by reflection; every config read, DB query and collectives
// call counts as a round trip. Each project has a description and a pinned flag for the viewer.
declare(strict_types=1);

namespace {
    require_once __DIR__ . '/../metrics-harness/fake-nc.php';
    require_once __DIR__ . '/../../../lib/Service/GlobalAdmins.php';
    require_once __DIR__ . '/../../../lib/Service/WorkingGroupRolePolicy.php';
    require_once __DIR__ . '/../../../lib/Service/GroupAdminPolicy.php';
    require_once __DIR__ . '/../../../lib/Service/ResourceResolver.php';
    require_once __DIR__ . '/../../../lib/Service/MembersService.php';
    require_once __DIR__ . '/../../../lib/Service/CategoryService.php';
    require_once __DIR__ . '/../../../lib/Controller/HomeController.php';
}

namespace OCA\ProjectHub\Service {
    class ActivityService {}
    class ProjectAccessService {}
    class GroupAdminService {}
    class EmailPreferenceService {}
}

namespace Harness {

use OCP\Server;
use OCA\ProjectHub\Controller\HomeController;
use OCA\ProjectHub\Service\CategoryService;
use OCA\ProjectHub\Service\MembersService;
use OCA\ProjectHub\Service\ResourceResolver;

final class Container {
    public function get(string $class): object {
        return Server::get($class);
    }
}

$seed = 50;
Data::seed($seed);
for ($i = 1; $i <= $seed; $i++) {
    Data::$tables['groupRows'][] = ['id' => $i, 'user_id' => 'org-admins', 'user_type' => 2];
}
$collectives = [];
for ($i = 1; $i <= $seed; $i++) {
    $collectives[] = new Collective($i, "Group $i");
}
Server::$services[\OCA\Collectives\Service\CollectiveService::class] = new CollectiveService($collectives);
Server::$services[\Psr\Log\LoggerInterface::class] = new Log();
\OC::$server = new Container();

$values = [];
for ($i = 1; $i <= $seed; $i += 3) {
    $values["user:alice/projecthub/pinned.$i"] = '1';
    $values["user:alice/projecthub/lastVisit.$i"] = (string)(1000 + $i);
    $values["projecthub/description.$i"] = "About $i";
}
$config = new Config($values);
$resolver = new ResourceResolver(new Db(), $config);
$users = new class implements \OCP\IUserManager {
    public function get(string $uid): object {
        return new \stdClass();
    }
};
$groups = new class implements \OCP\IGroupManager {
    public function isAdmin(string $uid): bool {
        return false;
    }
    public function getUserGroupIds(object $user): array {
        return ['proj-g1', 'proj-g2'];
    }
};
$appConfig = new class implements \OCP\IAppConfig {
    public function getValueString(string $app, string $key, string $default = ''): string {
        return $default;
    }
};
$members = new MembersService($resolver, $users, $groups, $appConfig, new class implements \OCP\Http\Client\IClientService {}, new Log());
$home = new HomeController(
    'projecthub',
    new class implements \OCP\IRequest {},
    new class implements \OCP\AppFramework\Services\IInitialState {},
    $config,
    new \OCA\ProjectHub\Service\ActivityService(),
    new Url(),
    new Db(),
    new \OCA\ProjectHub\Service\ProjectAccessService(),
    $resolver,
    $groups,
    new CategoryService($config),
    new \OCA\ProjectHub\Service\GroupAdminService(),
    new \OCA\ProjectHub\Service\EmailPreferenceService(),
    $members,
    $users,
    'alice',
);

$build = new \ReflectionMethod(HomeController::class, 'buildCards');
$GLOBALS['H'] = ['db' => 0, 'config' => 0, 'service' => 0];
$cards = $build->invoke($home, 'alice');
if (count($cards) !== $seed) {
    fwrite(STDERR, 'expected ' . $seed . ' cards, got ' . count($cards) . "\n");
    exit(1);
}
// Shape pin: the per-card values a stored key sets, and the defaults for a card with none.
$byId = [];
foreach ($cards as $card) {
    $byId[$card['id']] = $card;
}
$want = [
    1 => ['pinned' => true, 'lastVisit' => 1001, 'description' => 'About 1'],
    2 => ['pinned' => false, 'lastVisit' => 0, 'description' => ''],
];
foreach ($want as $id => $fields) {
    foreach ($fields as $k => $v) {
        if ($byId[$id][$k] !== $v) {
            fwrite(STDERR, "card $id $k: expected " . var_export($v, true) . ', got ' . var_export($byId[$id][$k], true) . "\n");
            exit(1);
        }
    }
}
echo 'METRIC php.home.cards ' . calls() . "\n";
}

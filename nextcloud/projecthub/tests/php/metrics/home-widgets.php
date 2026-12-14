<?php
// php.home.widgets: how many database queries and service calls ProjectDataService makes to
// build every project-home widget once for one project (one page load). Stubs the Nextcloud
// interfaces the path touches; the real ResourceResolver and ProjectDataService run on top.
// The fake database answers by table name, so the resolver takes its real path (group
// lookup, Deck board, Talk room, calendar share, group folder). Prints `METRIC home.widgets <n>` (the runner files it as php.home.widgets).
declare(strict_types=1);

namespace OCP { interface IConfig {} interface IDBConnection {} interface IURLGenerator {} interface IUserManager {} }
namespace OCP\DB\QueryBuilder { interface IQueryBuilder { const PARAM_INT = 1; const PARAM_STR = 2; const PARAM_BOOL = 3; const PARAM_INT_ARRAY = 101; const PARAM_STR_ARRAY = 102; } }
namespace OCP\Files { interface IRootFolder {} }
namespace OCP\Calendar { interface IManager {} }

namespace Harness {

use OCA\ProjectHub\Service\ActivityService;
use OCA\ProjectHub\Service\BoardService;
use OCA\ProjectHub\Service\CollectivesAdapter;
use OCA\ProjectHub\Service\ProjectDataService;
use OCA\ProjectHub\Service\ResourceResolver;
use OCP\DB\QueryBuilder\IQueryBuilder;

require_once __DIR__ . '/../../../lib/Service/GlobalAdmins.php';
require_once __DIR__ . '/../../../lib/Service/HillMapper.php';
require_once __DIR__ . '/../../../lib/Service/ResourceResolver.php';
require_once __DIR__ . '/../../../lib/Service/ActivityService.php';
require_once __DIR__ . '/../../../lib/Service/BoardService.php';
require_once __DIR__ . '/../../../lib/Service/CollectivesAdapter.php';
require_once __DIR__ . '/../../../lib/Service/ProjectDataService.php';

/** Every database round trip and service call the path makes. */
$GLOBALS['calls'] = 0;

/** Rows a query returns, by the table it reads from. Anything unlisted is empty. */
const FIXTURE = [
    'collectives' => [['user_id' => 'proj-enormicom-hq'], ['user_id' => 'tier-active-enormicom-hq']],
    'deck_boards' => [['id' => 3, 'title' => 'Enormicom HQ']],
    'talk_rooms' => [['id' => 9, 'token' => 'tok9', 'name' => 'Enormicom HQ – Chat', 'last_message' => 5, 'last_activity' => 1]],
    'talk_attendees' => [['last_read_message' => 2]],
    'comments' => [['id' => 5, 'actor_type' => 'users', 'actor_id' => 'cy', 'message' => 'See you', 'creation_timestamp' => '2026-12-01 10:00:00', 'n' => 1]],
    'dav_shares' => [['id' => 4, 'uri' => 'enormicom-hq', 'displayname' => 'Enormicom HQ Schedule']],
    'group_folders' => [['folder_id' => 5]],
    'deck_stacks' => [['title' => 'Uphill'], ['title' => 'Crest'], ['title' => 'Downhill'], ['title' => 'Done']],
];

class FakeExpr {
    public function __call(string $m, array $a): string { return $m; }
}

class FakeResult {
    /** @param list<array<string, mixed>> $rows */
    public function __construct(private array $rows) {}
    public function fetch(): array|false { return array_shift($this->rows) ?? false; }
    public function fetchAll(): array { return $this->rows; }
    public function fetchOne(): mixed { return $this->rows[0] ? array_values($this->rows[0])[0] : false; }
    public function closeCursor(): void {}
}

class FakeQb implements IQueryBuilder {
    private string $table = '';

    public function __call(string $m, array $a): mixed {
        if ($m === 'from') {
            $this->table = (string)$a[0];
        }
        // Chainable builder methods return the builder; the rest (expr, func, ...) return a stub.
        return in_array($m, ['select', 'selectAlias', 'selectDistinct', 'addSelect', 'from', 'innerJoin', 'leftJoin',
            'where', 'andWhere', 'orWhere', 'orderBy', 'setMaxResults', 'setFirstResult'], true) ? $this : new FakeExpr();
    }
    public function expr(): FakeExpr { return new FakeExpr(); }
    public function func(): FakeExpr { return new FakeExpr(); }
    public function createNamedParameter(mixed $v, int $t = 0): string { return '?'; }
    public function executeQuery(): FakeResult {
        $GLOBALS['calls']++;
        return new FakeResult(FIXTURE[$this->table] ?? []);
    }
}

class FakeDb implements \OCP\IDBConnection {
    public function getQueryBuilder(): FakeQb { return new FakeQb(); }
    public function escapeLikeParameter(string $p): string { return $p; }
}

class FakeConfig implements \OCP\IConfig {
    // No pins: the lookups go through the database, as for an unpinned project.
    public function getAppValue(string $app, string $key, string $default = ''): string { return $default; }
    public function getAppKeys(string $app): array { return []; }
}

class FakeUrl implements \OCP\IURLGenerator {
    public function linkToRoute(string $name, array $p = []): string { return '/index.php/' . $name; }
}

class FakeUsers implements \OCP\IUserManager {
    public function get(string $uid): null { return null; }
}

class FakeRoot implements \OCP\Files\IRootFolder {
    public function getUserFolder(string $uid): null { $GLOBALS['calls']++; return null; }
}

class FakeCalendars implements \OCP\Calendar\IManager {
    public function getCalendarsForPrincipal(string $p): array { $GLOBALS['calls']++; return []; }
    public function newQuery(string $p): object { return new class { public function __call($m, $a): mixed { return $this; } }; }
    public function searchForPrincipal(object $q): array { $GLOBALS['calls']++; return []; }
}

class FakeActivity extends ActivityService {
    public function __construct() {}
    public function getFeedForName(string $name, int $limit = 15, ?string $uid = null, ?int $folderId = null): array {
        $GLOBALS['calls']++;
        return [];
    }
}

class FakeBoard extends BoardService {
    public function __construct() {}
    public function list(string $uid, array $c, int $limit = 3, int $before = 0): array {
        $GLOBALS['calls']++;
        return ['available' => false];
    }
}

class FakeCollectives extends CollectivesAdapter {
    public function __construct() {}
    public function recentPages(string $uid, int $id, int $limit = 5): array {
        $GLOBALS['calls']++;
        return [];
    }
}

$svc = new ProjectDataService(
    new FakeDb(),
    new FakeUsers(),
    new FakeUrl(),
    new FakeActivity(),
    new FakeCalendars(),
    new FakeCollectives(),
    new ResourceResolver(new FakeDb(), new FakeConfig()),
    new FakeRoot(),
    new FakeBoard(),
);

$uid = 'ana';
$c = ['id' => 7, 'name' => 'Enormicom HQ', 'slug' => 'enormicom-hq', 'emoji' => ''];

// One page load of the project home: every widget the home batch asks for, in the batch's order.
foreach (['docs', 'todos', 'schedule', 'chat', 'files', 'activity', 'assignments', 'hill', 'board'] as $name) {
    $svc->widget($uid, $c, $name);
}

echo 'METRIC home.widgets ' . $GLOBALS['calls'] . "\n";
}

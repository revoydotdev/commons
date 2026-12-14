<?php
// Fake Nextcloud surface for the perf scenarios in tests/php/metrics/*.php. It is not a test of
// results: it counts round trips (DB queries, IConfig reads, collectives/group service calls) so
// the gate can see N+1 patterns. Rows are filtered by WHERE conditions whose column exists in the
// row (a column the fake does not model is treated as satisfied), so the branches taken stay
// realistic. Each scenario file requires this once and reads $GLOBALS['H'] counters.
declare(strict_types=1);

namespace OCP\DB\QueryBuilder {
    interface IQueryBuilder {
        const PARAM_INT = 1;
        const PARAM_STR = 2;
        const PARAM_BOOL = 5;
        const PARAM_INT_ARRAY = 101;
        const PARAM_STR_ARRAY = 102;
    }
}

namespace OCP {
    interface IDBConnection {}
    interface IConfig {}
    interface IAppConfig {}
    interface IURLGenerator {}
    interface IUserManager {}
    interface IGroupManager {}
    interface IUser {}
    interface IGroup {}
}

namespace OCP\L10N {
    interface IFactory {}
}

namespace OCP\Mail {
    interface IMailer {}
}

namespace OCP\Notification {
    interface IManager {}
}

namespace OCP {

    /** Service locator stand-in: Server::get() returns whatever the scenario registered. */
    class Server {
        /** @var array<string, object> */
        public static array $services = [];
        public static function get(string $class): object {
            if (!isset(self::$services[$class])) {
                throw new \RuntimeException('no fake registered for ' . $class);
            }
            return self::$services[$class];
        }
    }
}

namespace Psr\Log {
    interface LoggerInterface {}
}

namespace OCP\AppFramework {
    abstract class Controller {
        public function __construct(string $appName, $request) {}
    }
}

namespace OCP\AppFramework\Services {
    interface IInitialState {}
}

namespace OCP\Http\Client {
    interface IClientService {}
}

namespace OCP {
    interface IRequest {}
}

namespace {
    /** The global service container the collectives code reaches through OC::$server. */
    class OC {
        public static $server;
        public static string $WEBROOT = '';
    }
}

namespace Harness {

use OCP\DB\QueryBuilder\IQueryBuilder;

/** Round trips made so far, by kind. */
$GLOBALS['H'] = ['db' => 0, 'config' => 0, 'service' => 0];

/** The number a scenario prints: every round trip, whatever its kind. */
function calls(): int {
    return array_sum($GLOBALS['H']);
}

/** Marker wrapping a value that came from createNamedParameter(), so WHERE can test it. */
final class Param {
    public function __construct(public mixed $value) {}
}

final class Cond {
    public function __construct(public string $column, public string $op, public mixed $value) {}
}

final class Expr {
    public function __call(string $op, array $args): Cond {
        [$a, $b] = [$args[0] ?? '', $args[1] ?? null];
        return new Cond((string)$a, $op, $b);
    }
}

final class Result {
    private int $i = 0;
    /** @param list<array<string, mixed>> $rows */
    public function __construct(private array $rows) {}
    public function fetch(): array|false {
        return $this->rows[$this->i++] ?? false;
    }
    public function fetchOne(): mixed {
        return $this->rows[0][array_key_first($this->rows[0] ?? []) ?? ''] ?? false;
    }
    public function fetchAll(): array {
        return $this->rows;
    }
    public function closeCursor(): bool {
        return true;
    }
}

/** Rows for every table the scenarios touch. Built once per scenario by Data::seed(). */
final class Data {
    /** @var array<string, list<array<string, mixed>>> */
    public static array $tables = [];

    /** @param list<string> $joins */
    public static function rowsFor(string $table, array $joins): array {
        if ($table === 'collectives' && in_array('circles_member', $joins, true)) {
            return self::$tables['groupRows'];
        }
        if ($table === 'deck_boards' && in_array('deck_board_acl', $joins, true)) {
            return self::$tables['deck_boards'];
        }
        if ($table === 'dav_shares' && in_array('calendars', $joins, true)) {
            return self::$tables['dav_shares'];
        }
        if ($table === 'talk_rooms' && in_array('talk_attendees', $joins, true)) {
            return self::$tables['talk_rooms'];
        }
        return self::$tables[$table] ?? [];
    }

    /**
     * 50 collectives "Group 1".."Group 50". Group i owns Talk room tok<i> ("Group i – Chat"),
     * Deck board i ("Group i"), calendar cal<i> ("Group i Schedule") shared to proj-g<i>, and
     * group folder "Group i". Every collective also carries site-admins, which is ignored.
     */
    public static function seed(int $n = 50): void {
        self::$tables = ['groupRows' => [], 'talk_rooms' => [], 'deck_boards' => [], 'dav_shares' => [], 'group_folders' => [], 'talk_attendees' => [], 'calendarobjects' => [], 'projecthub_meetings' => []];
        for ($i = 1; $i <= $n; $i++) {
            self::$tables['groupRows'][] = ['id' => $i, 'user_id' => "proj-g$i", 'user_type' => 2];
            self::$tables['groupRows'][] = ['id' => $i, 'user_id' => 'site-admins', 'user_type' => 2];
            self::$tables['talk_rooms'][] = ['id' => $i, 'token' => "tok$i", 'name' => "Group $i – Chat", 'last_message' => 0, 'last_activity' => 0, 'actor_type' => 'groups', 'actor_id' => "proj-g$i", 'room_id' => $i];
            self::$tables['talk_attendees'][] = ['room_id' => $i, 'actor_type' => 'groups', 'actor_id' => "proj-g$i"];
            self::$tables['deck_boards'][] = ['id' => $i, 'title' => "Group $i", 'archived' => false, 'deleted_at' => 0, 'board_id' => $i, 'type' => 1, 'participant' => "proj-g$i"];
            self::$tables['dav_shares'][] = ['id' => $i, 'resourceid' => $i, 'uri' => "cal$i", 'displayname' => "Group $i Schedule", 'principaluri' => "principals/groups/proj-g$i", 'type' => 'calendar', 'cal_id' => $i];
            self::$tables['group_folders'][] = ['folder_id' => $i, 'mount_point' => "Group $i"];
        }
    }
}

final class Db implements \OCP\IDBConnection {
    public function getQueryBuilder(): Qb {
        return new Qb();
    }
}

final class Qb implements IQueryBuilder {
    private string $table = '';
    /** @var list<string> */
    private array $joins = [];
    /** @var list<Cond> */
    private array $where = [];
    private ?int $limit = null;
    private array $orderBy = [];

    public function select(...$columns): self {
        return $this;
    }
    public function selectDistinct(...$columns): self {
        return $this;
    }
    public function addSelect(...$columns): self {
        return $this;
    }
    public function from(string $table, ?string $alias = null): self {
        $this->table = $table;
        return $this;
    }
    public function innerJoin(string $fromAlias, string $table, string $alias, mixed $condition = null): self {
        $this->joins[] = $table;
        return $this;
    }
    public function leftJoin(string $fromAlias, string $table, string $alias, mixed $condition = null): self {
        $this->joins[] = $table;
        return $this;
    }
    public function where(mixed ...$predicates): self {
        foreach ($predicates as $p) {
            if ($p instanceof Cond) {
                $this->where[] = $p;
            }
        }
        return $this;
    }
    public function andWhere(mixed ...$predicates): self {
        return $this->where(...$predicates);
    }
    public function orWhere(mixed ...$predicates): self {
        return $this;
    }
    public function orderBy(mixed ...$args): self {
        return $this;
    }
    public function setMaxResults(?int $n): self {
        $this->limit = $n;
        return $this;
    }
    public function setFirstResult(int $n): self {
        return $this;
    }
    public function expr(): Expr {
        return new Expr();
    }
    public function createNamedParameter(mixed $value, mixed $type = null, mixed $placeHolder = null): Param {
        return new Param($value);
    }
    public function executeQuery(): Result {
        $GLOBALS['H']['db']++;
        $rows = [];
        foreach (Data::rowsFor($this->table, $this->joins) as $row) {
            if ($this->matches($row)) {
                $rows[] = $row;
            }
        }
        if ($this->limit !== null) {
            $rows = array_slice($rows, 0, $this->limit);
        }
        return new Result($rows);
    }
    public function delete(string $table): self {
        $this->table = $table;
        return $this;
    }
    public function executeStatement(): int {
        $GLOBALS['H']['db']++;
        return 1;
    }

    /** @param array<string, mixed> $row */
    private function matches(array $row): bool {
        foreach ($this->where as $c) {
            if (!$c->value instanceof Param) {
                continue; // column-to-column join condition
            }
            $col = substr($c->column, (int)strrpos('.' . $c->column, '.'));
            if (!array_key_exists($col, $row)) {
                continue; // column not modelled for this table
            }
            $v = $c->value->value;
            $ok = match ($c->op) {
                'eq' => $row[$col] == $v,
                'in' => in_array($row[$col], (array)$v, false),
                default => true,
            };
            if (!$ok) {
                return false;
            }
        }
        return true;
    }
}

/** A collectives service result, shaped like OCA\Collectives\Db\Collective. */
final class Collective {
    public function __construct(private int $id, private string $name) {}
    public function getId(): int {
        return $this->id;
    }
    public function getName(): string {
        return $this->name;
    }
    public function getSlug(): string {
        return strtolower(str_replace(' ', '-', $this->name));
    }
    public function getEmoji(): ?string {
        return null;
    }
}

final class CollectiveService {
    /** @var list<Collective> */
    public function __construct(private array $collectives) {}
    public function getCollectives(string $uid): array {
        $GLOBALS['H']['service']++;
        return $this->collectives;
    }
}

final class Config implements \OCP\IConfig {
    /** @param array<string, string> $values app values keyed "app/key" */
    public function __construct(private array $values = []) {}
    public function getAppValue(string $app, string $key, string $default = ''): string {
        $GLOBALS['H']['config']++;
        return $this->values["$app/$key"] ?? $default;
    }
    public function getAppKeys(string $app): array {
        $GLOBALS['H']['config']++;
        return array_values(array_map(static fn(string $k): string => substr($k, strlen($app) + 1), array_filter(array_keys($this->values), static fn(string $k): bool => str_starts_with($k, "$app/"))));
    }
    public function getUserKeys(string $uid, string $app, string $prefix = ''): array {
        $GLOBALS['H']['config']++;
        $base = "user:$uid/$app/";
        $out = [];
        foreach (array_keys($this->values) as $k) {
            if (str_starts_with($k, $base) && str_starts_with(substr($k, strlen($base)), $prefix)) {
                $out[] = substr($k, strlen($base));
            }
        }
        return $out;
    }
    public function getUserValue(string $uid, string $app, string $key, string $default = ''): string {
        $GLOBALS['H']['config']++;
        return $this->values["user:$uid/$app/$key"] ?? $default;
    }
    public function setAppValue(string $app, string $key, string $value): void {
        $this->values["$app/$key"] = $value;
    }
}

final class Url implements \OCP\IURLGenerator {
    public function linkToRoute(string $name, array $parameters = []): string {
        return '/index.php/apps/' . $name . '/' . implode('/', $parameters);
    }
}

final class Log implements \Psr\Log\LoggerInterface {
    public function __call(string $m, array $a): void {}
}

}

<?php
// Fake CardDAV backend, groups and users for the background-job scenarios in tests/php/metrics/.
// The backend keeps state, so a warm-up run creates the address books and a measured run is the
// steady-state hourly run. Every backend call and group/user read counts as a round trip.
declare(strict_types=1);

namespace {
    require_once __DIR__ . '/fake-nc.php';
    require_once __DIR__ . '/../../../lib/Service/GlobalAdmins.php';
    require_once __DIR__ . '/../../../lib/Service/WorkingGroupRolePolicy.php';
    require_once __DIR__ . '/../../../lib/Service/ActiveContactsPolicy.php';
    require_once __DIR__ . '/../../../lib/Service/MembersService.php';
    require_once __DIR__ . '/../../../lib/Service/ResourceResolver.php';
    require_once __DIR__ . '/../../../lib/Service/ActiveContactsService.php';
}

namespace OCA\DAV\CardDAV {
    final class AddressBook {
        public function __construct(public $backend, public array $book, public $l10n) {}
    }

    /** In-memory stand-in for the CardDAV backend methods ActiveContactsService calls. */
    final class CardDavBackend {
        /** @var array<int, array<string, mixed>> */
        public array $books = [];
        /** @var array<int, array<string, string>> uri => carddata, per book */
        public array $cards = [];
        /** @var array<int, list<array<string, mixed>>> */
        public array $shares = [];
        private int $next = 1;

        private function hit(): void {
            $GLOBALS['H']['db']++;
        }
        public function getAddressBooksByUri(string $principal, string $uri): array|false {
            $this->hit();
            foreach ($this->books as $b) {
                if ($b['principaluri'] === $principal && $b['uri'] === $uri) {
                    return $b;
                }
            }
            return false;
        }
        public function getAddressBooksForUser(string $principal): array {
            $this->hit();
            return array_values(array_filter($this->books, static fn(array $b): bool => $b['principaluri'] === $principal));
        }
        public function getAddressBookById(int $id): ?array {
            $this->hit();
            return $this->books[$id] ?? null;
        }
        public function createAddressBook(string $principal, string $uri, array $props): int {
            $this->hit();
            $id = $this->next++;
            $this->books[$id] = ['id' => $id, 'principaluri' => $principal, 'uri' => $uri, '{DAV:}displayname' => $props['{DAV:}displayname']];
            $this->cards[$id] = [];
            $this->shares[$id] = [];
            return $id;
        }
        public function deleteAddressBook(int $id): void {
            $this->hit();
            unset($this->books[$id], $this->cards[$id], $this->shares[$id]);
        }
        public function getCards(int $bookId): array {
            $this->hit();
            $out = [];
            foreach ($this->cards[$bookId] ?? [] as $uri => $data) {
                $out[] = ['uri' => $uri, 'carddata' => $data];
            }
            return $out;
        }
        public function createCard(int $bookId, string $uri, string $data, bool $isNew = false): void {
            $this->hit();
            $this->cards[$bookId][$uri] = $data;
        }
        public function updateCard(int $bookId, string $uri, string $data): void {
            $this->hit();
            $this->cards[$bookId][$uri] = $data;
        }
        public function deleteCard(int $bookId, string $uri): void {
            $this->hit();
            unset($this->cards[$bookId][$uri]);
        }
        public function getShares(int $bookId): array {
            $this->hit();
            return $this->shares[$bookId] ?? [];
        }
        public function updateShares(AddressBook $shareable, array $add, array $remove): void {
            $this->hit();
            $id = (int)$shareable->book['id'];
            $this->shares[$id] = array_values(array_filter($this->shares[$id], static fn(array $s): bool => !in_array($s['href'], $remove, true)));
            foreach ($add as $a) {
                $this->shares[$id][] = ['href' => $a['href'], 'readOnly' => true];
            }
        }
        public function updateAddressBook($id, $patch): void {
            $this->hit();
        }
    }
}

namespace Harness {

use OCA\DAV\CardDAV\CardDavBackend;
use OCA\ProjectHub\Service\ActiveContactsService;
use OCA\ProjectHub\Service\ResourceResolver;

final class User implements \OCP\IUser {
    public function __construct(private string $uid) {}
    public function getUID(): string {
        return $this->uid;
    }
    public function getDisplayName(): string {
        return ucfirst($this->uid);
    }
    public function isEnabled(): bool {
        return true;
    }
}

final class Group implements \OCP\IGroup {
    /** @param list<string> $uids */
    public function __construct(private array $uids) {}
    public function getUsers(): array {
        $GLOBALS['H']['db']++;
        return array_map(static fn(string $u): User => new User($u), $this->uids);
    }
}

final class GroupManager implements \OCP\IGroupManager {
    /** @var array<string, list<string>> */
    public array $members = [];
    public function get(string $gid): ?Group {
        $GLOBALS['H']['db']++;
        return isset($this->members[$gid]) ? new Group($this->members[$gid]) : null;
    }
}

final class UserManager implements \OCP\IUserManager {
    public function userExists(string $uid): bool {
        $GLOBALS['H']['db']++;
        return true;
    }
}

final class L10n {
    public function get(string $app): self {
        return $this;
    }
}

/**
 * 50 project groups proj-g<i>, each with chair-g<i> whose tier is tier-active-g<i> (3 members),
 * and the three global admins in org-admins. Every project has a collective, so the sync covers all 50.
 */
function activeContactsService(): ActiveContactsService {
    Data::seed(50);
    $groups = new GroupManager();
    $groups->members['org-admins'] = ['admin1', 'admin2', 'admin3'];
    for ($i = 1; $i <= 50; $i++) {
        $groups->members["tier-active-g$i"] = ["m{$i}a", "m{$i}b", "m{$i}c"];
    }
    $collectives = [];
    for ($i = 1; $i <= 50; $i++) {
        $collectives[] = ['id' => $i, 'circle_unique_id' => "c$i", 'name' => "Group $i", 'display_name' => "Group $i"];
    }
    Data::$tables['collectives'] = $collectives;
    $resolver = new ResourceResolver(new Db(), new Config([]));
    $backend = new CardDavBackend();
    $l10n = new class implements \OCP\L10N\IFactory {
        public function get(string $app): L10n {
            return new L10n();
        }
    };
    return new ActiveContactsService($backend, new UserManager(), $groups, new Db(), new Config([]), $l10n, $resolver, new Log());
}

}

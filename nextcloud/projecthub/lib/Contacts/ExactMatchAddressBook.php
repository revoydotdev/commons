<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Contacts;

use OCA\ProjectHub\Service\ExactContactPolicy;
use OCA\ProjectHub\Service\MembersService;
use OCP\Constants;
use OCP\IAddressBook;
use OCP\IURLGenerator;
use OCP\IUser;
use OCP\IUserManager;
use OCP\IUserSession;

/**
 * "ProjectHub people" (1.42.0): an in-memory, read-only book registered with the contacts manager
 * (Application::boot). It lets Calendar's attendee box, and anything else that searches the
 * contacts manager, find an account when the signed-in user types its whole email address or exact
 * user id (ExactContactPolicy) or, since 1.42.1, any part of a name, user id or address
 * (MembersService::searchPeople), at most ExactContactPolicy::MAX_RESULTS rows. It is not a CardDAV address book, so it is never
 * listed or browsable in the Contacts app, and it is not the system address book
 * (isSystemAddressBook false), which stays off.
 */
class ExactMatchAddressBook implements IAddressBook {
    public const KEY = 'projecthub-people';

    public function __construct(
        private IUserManager $users,
        private IUserSession $session,
        private IURLGenerator $urls,
        private MembersService $members,
    ) {
    }

    public function getKey() {
        return self::KEY;
    }

    public function getUri(): string {
        return self::KEY;
    }

    public function getDisplayName() {
        return 'ProjectHub people';
    }

    /**
     * @param string $pattern
     * @param array $searchProperties
     * @param array $options
     * @return list<array<string, mixed>>
     */
    public function search($pattern, $searchProperties, $options) {
        if (!$this->session->getUser() instanceof IUser) {
            return [];
        }
        $limit = ExactContactPolicy::limit($options);
        $terms = ExactContactPolicy::terms($pattern, $searchProperties);
        if ($limit === 0) {
            return [];
        }
        $found = [];
        if ($terms['email'] !== null) {
            foreach ($this->users->getByEmail($terms['email']) as $user) {
                if ($user instanceof IUser && ExactContactPolicy::sameAddress($user->getEMailAddress(), $terms['email'])) {
                    $found[$user->getUID()] = $user;
                }
            }
        }
        if ($terms['uid'] !== null) {
            // LDAP-backed ids are case-sensitive in get(); ours are lower-case, so try that too.
            $user = $this->users->get($terms['uid']) ?? $this->users->get(mb_strtolower($terms['uid']));
            if ($user instanceof IUser && ExactContactPolicy::sameUid($user->getUID(), $terms['uid'])) {
                $found[$user->getUID()] = $user;
            }
        }
        // 1.42.1: any part of a name, user id or address (decided 2026-12-09; brute-forcing is not a
        // concern). Same search as the group Calendar's invitee picker.
        $partial = trim((string)$pattern);
        // Only for searches that look at names or addresses (Calendar asks for UID, FN, EMAIL); a
        // federated-share lookup (CLOUD) must not get rows it cannot use.
        $props = array_map('strtoupper', array_filter(is_array($searchProperties) ? $searchProperties : [], 'is_string'));
        $wantsPeople = array_intersect($props, ['FN', 'EMAIL']) !== [];
        if ($wantsPeople && mb_strlen($partial) >= 2 && preg_match('/[*%?]/', $partial) !== 1) {
            foreach ($this->members->searchPeople($partial, $limit) as $m) {
                $user = $this->users->get($m['uid']);
                if ($user instanceof IUser) {
                    $found[$user->getUID()] = $user;
                }
            }
        }
        $out = [];
        foreach ($found as $user) {
            $email = trim((string)$user->getEMailAddress());
            if (!$user->isEnabled() || $email === '') {
                continue;
            }
            $out[] = ExactContactPolicy::row($user->getUID(), (string)$user->getDisplayName(), $email, $this->avatar($user->getUID()));
            if (count($out) >= $limit) {
                break;
            }
        }
        return $out;
    }

    private function avatar(string $uid): string {
        try {
            return $this->urls->linkToRouteAbsolute('core.avatar.getAvatar', ['userId' => $uid, 'size' => 64]);
        } catch (\Throwable) {
            return '';
        }
    }

    /** Read-only: nothing is created or changed here. */
    public function createOrUpdate($properties) {
        return [];
    }

    public function getPermissions() {
        return Constants::PERMISSION_READ;
    }

    public function delete($id) {
        return false;
    }

    public function isShared(): bool {
        return false;
    }

    public function isSystemAddressBook(): bool {
        return false;
    }
}

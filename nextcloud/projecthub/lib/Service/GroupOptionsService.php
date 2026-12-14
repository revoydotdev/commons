<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCA\ProjectHub\Controller\HomeController;
use OCP\IConfig;
use OCP\IGroupManager;
use Psr\Log\LoggerInterface;

/**
 * Per-user group options: the in-app notification level (notify.<id>) and, while
 * app config email_mode lets this person see it, the email level (email.<id>, see
 * EmailPreferenceService) plus the person-wide email settings.
 */
class GroupOptionsService {

    public const APP = 'projecthub';

    public function __construct(
        private IConfig $config,
        private IGroupManager $groupManager,
        private ResourceResolver $resolver,
        private CategoryService $categories,
        private LoggerInterface $logger,
        private EmailPreferenceService $email,
        private NativeMailGuard $nativeMail,
    ) {
    }

    public function notifyLevel(string $uid, int $id): string {
        return GroupOptionsPolicy::parseNotify($this->config->getUserValue($uid, self::APP, 'notify.' . $id, ''));
    }

    /**
     * Groups the caller can reach through their own Collectives list, with the
     * same archived rule as the home page (admins only).
     *
     * @return list<array{id:int,name:string,category:string,notify:string,email:?array,
     *   resources:array{talkToken:?string,deckBoardId:?int,calendarUri:?string}}>
     */
    public function listGroups(string $uid): array {
        $groups = [];
        foreach ($this->memberCollectives($uid) as $c) {
            $groups[] = $this->shape($uid, $c);
        }
        return GroupOptionsPolicy::sortGroups($groups, $this->categories->keys());
    }

    /** @return array|null the group, or null when the caller cannot see that collective */
    public function getGroup(string $uid, int $id): ?array {
        foreach ($this->memberCollectives($uid) as $c) {
            if ($c['id'] === $id) {
                return $this->shape($uid, $c);
            }
        }
        return null;
    }

    /**
     * @param array{notify?:string, email?:string} $changes already validated
     * @return array|null updated group, null when not a member
     * @throws \InvalidArgumentException 'email_disabled' | 'below_floor', nothing stored
     */
    public function update(string $uid, int $id, array $changes): ?array {
        if ($this->getGroup($uid, $id) === null) {
            return null;
        }
        if (isset($changes['email'])) {
            $this->checkEmailChange($uid, $id, $changes['email']);
        }
        if (isset($changes['notify'])) {
            $this->config->setUserValue($uid, self::APP, 'notify.' . $id, $changes['notify']);
        }
        if (isset($changes['email'])) {
            $this->email->setOverride($uid, $id, $changes['email']);
        }
        return $this->getGroup($uid, $id);
    }

    /** One project's email change: only when email settings are shown, never below the tier floor. */
    private function checkEmailChange(string $uid, int $id, string $level): void {
        if (!$this->email->uiEnabled($uid)) {
            throw new \InvalidArgumentException('email_disabled');
        }
        $tier = $this->email->tier($uid, $id);
        if ($tier === EmailPreferencePolicy::TIER_NONE && $level !== 'default') {
            throw new \InvalidArgumentException('not_in_project');
        }
        if ($level !== 'default' && EmailPreferencePolicy::belowFloor($tier, $level)) {
            throw new \InvalidArgumentException('below_floor');
        }
    }

    /**
     * Person-wide email settings for the Notifications page.
     *
     * @return ?array{global:string, personalNow:bool, digestHour:int, nativeMailArmed:bool} null when email_mode does not show email settings to this person
     */
    public function emailSettings(string $uid): ?array {
        if (!$this->email->uiEnabled($uid)) {
            return null;
        }
        return $this->email->settings($uid) + ['nativeMailArmed' => $this->nativeMail->isArmedFor($uid)];
    }

    /**
     * @param array{global?:string, personalNow?:bool, nativeMail?:string} $changes already validated
     * @return array{email: array, nativeMailError?: bool}
     * @throws \InvalidArgumentException 'email_disabled'
     */
    public function updateEmailSettings(string $uid, array $changes): array {
        if (!$this->email->uiEnabled($uid)) {
            throw new \InvalidArgumentException('email_disabled');
        }
        $this->email->saveSettings($uid, $changes);
        $out = [];
        if (($changes['nativeMail'] ?? null) === 'off' && !$this->nativeMail->disarm($uid)) {
            $out['nativeMailError'] = true;
        }
        return ['email' => $this->emailSettings($uid)] + $out;
    }

    /**
     * Apply one level to many groups with the same membership rule as update().
     * Ids the caller cannot reach (or archived ones) report not_found and are skipped.
     * An email level below a group's floor is stored and reported `clamped` (spec §2.5):
     * an active member who sets every group to No email still gets the daily summary
     * where they are active, and No email again once they step back.
     *
     * @param ?list<int> $ids null = every group listed for the caller
     * @param array{notify?:string, email?:string} $changes already validated
     * @return array{groups: list<array>, results: list<array{id:int,ok:bool,error?:string,clamped?:bool}>}
     * @throws \InvalidArgumentException 'email_disabled', nothing stored
     */
    public function updateMany(string $uid, ?array $ids, array $changes): array {
        if (isset($changes['email']) && !$this->email->uiEnabled($uid)) {
            throw new \InvalidArgumentException('email_disabled');
        }
        $visible = [];
        foreach ($this->memberCollectives($uid) as $c) {
            $visible[$c['id']] = true;
        }
        $targets = $ids ?? array_keys($visible);
        $results = [];
        foreach ($targets as $id) {
            $id = (int)$id;
            if (!isset($visible[$id])) {
                $results[] = ['id' => $id, 'ok' => false, 'error' => 'not_found'];
                continue;
            }
            $result = ['id' => $id, 'ok' => true];
            $tier = isset($changes['email']) ? $this->email->tier($uid, $id) : null;
            if ($tier === EmailPreferencePolicy::TIER_NONE) {
                $results[] = ['id' => $id, 'ok' => false, 'error' => 'not_in_project'];
                continue;
            }
            if (isset($changes['notify'])) {
                $this->config->setUserValue($uid, self::APP, 'notify.' . $id, $changes['notify']);
            }
            if ($tier !== null) {
                $this->email->setOverride($uid, $id, $changes['email']);
                if ($changes['email'] !== 'default' && EmailPreferencePolicy::belowFloor($tier, $changes['email'])) {
                    $result['clamped'] = true;
                }
            }
            $results[] = $result;
        }
        return ['groups' => $this->listGroups($uid), 'results' => $results];
    }

    private function shape(string $uid, array $c): array {
        $id = $c['id'];
        return [
            'id' => $id,
            'name' => $c['name'],
            'category' => $this->categories->categoryFor($c['name'], $this->categories->overrideFor($id)),
            'notify' => $this->notifyLevel($uid, $id),
            // null while email_mode does not show email settings to this person
            'email' => $this->email->uiEnabled($uid) ? $this->email->describe($uid, $id) : null,
            'resources' => $this->resources($c),
        ];
    }

    /** @return array{talkToken:?string,deckBoardId:?int,calendarUri:?string} */
    private function resources(array $c): array {
        try {
            $r = $this->resolver->resolve(['id' => $c['id'], 'name' => $c['name']]);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: option resources failed: ' . $e->getMessage(), ['exception' => $e]);
            $r = [];
        }
        return [
            'talkToken' => $r['talkToken'] ?? null,
            'deckBoardId' => $r['deckBoardId'] ?? null,
            'calendarUri' => $r['calendarUri'] ?? null,
        ];
    }

    /** @return list<array{id:int,name:string}> */
    private function memberCollectives(string $uid): array {
        try {
            $service = \OC::$server->get(\OCA\Collectives\Service\CollectiveService::class);
            $collectives = $service->getCollectives($uid);
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: failed to load collectives: ' . $e->getMessage(), ['exception' => $e]);
            return [];
        }
        $archived = HomeController::parseIdList($this->config->getAppValue(self::APP, 'archived_projects', ''));
        $out = [];
        foreach ($collectives as $c) {
            $id = (int)$c->getId();
            // Archived groups never appear in Group options, for admins either.
            if (in_array($id, $archived, true)) {
                continue;
            }
            $out[] = ['id' => $id, 'name' => (string)$c->getName()];
        }
        return $out;
    }
}

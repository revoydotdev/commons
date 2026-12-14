<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;

/**
 * Reads and writes the email preference keys (spec §2.4–2.6) and answers the
 * effective level, using EmailPreferencePolicy for every rule and ProjectTierResolver
 * for the tier at evaluation time. Callers that list projects (Group options) check
 * membership themselves; effective() also returns off for a non-member, so the digest
 * and the immediate sender can call it for any (uid, project) pair.
 */
class EmailPreferenceService implements EmailLevelProvider {

    public const APP = 'projecthub';

    public function __construct(
        private IConfig $config,
        private ProjectTierResolver $tiers,
    ) {
    }

    // ---- EmailLevelProvider ----

    /** Project level, i.e. the Message Board channel. May also return 'mentions'. */
    public function effective(string $uid, int $collectiveId): string {
        return $this->effectiveFor($uid, $collectiveId, EmailPreferencePolicy::CHANNEL_BOARD);
    }

    public function globalOff(string $uid): bool {
        return EmailPreferencePolicy::isGlobalOff($this->config->getUserValue($uid, self::APP, EmailPreferencePolicy::KEY_GLOBAL, 'on'));
    }

    // ---- reads ----

    /** Per-channel effective level; channels share the project override until slice 5. */
    public function effectiveFor(string $uid, int $collectiveId, string $channel): string {
        $t = $this->tiers->resolve($uid, $collectiveId);
        return EmailPreferencePolicy::effective($t['tier'], $this->override($uid, $collectiveId), $channel, $this->globalOff($uid), $t['baseTier']);
    }

    public function personalNow(string $uid): bool {
        return EmailPreferencePolicy::personalNow($this->config->getUserValue($uid, self::APP, EmailPreferencePolicy::KEY_PERSONAL_NOW, '1'));
    }

    public function override(string $uid, int $collectiveId): ?string {
        return EmailPreferencePolicy::parseLevel($this->config->getUserValue($uid, self::APP, EmailPreferencePolicy::key($collectiveId), ''));
    }

    /** The UI's view of one project (see EmailPreferencePolicy::describe). */
    public function describe(string $uid, int $collectiveId): array {
        $t = $this->tiers->resolve($uid, $collectiveId);
        return EmailPreferencePolicy::describe($t['tier'], $this->override($uid, $collectiveId), $this->globalOff($uid), $t['baseTier']);
    }

    public function tier(string $uid, int $collectiveId): string {
        return $this->tiers->tierFor($uid, $collectiveId);
    }

    /** @return array{global:string, personalNow:bool, digestHour:int} */
    public function settings(string $uid): array {
        return [
            'global' => $this->globalOff($uid) ? 'off' : 'on',
            'personalNow' => $this->personalNow($uid),
            // Hidden until slice 5; shown as text on the page.
            'digestHour' => 7,
        ];
    }

    public function mode(): string {
        return EmailPreferencePolicy::parseMode($this->config->getAppValue(self::APP, 'email_mode', 'off'));
    }

    /** Whether this person sees the email settings (app config email_mode + email_pilot_uids). */
    public function uiEnabled(?string $uid): bool {
        return EmailPreferencePolicy::uiEnabled(
            $this->mode(),
            $uid,
            EmailPreferencePolicy::parseUidList($this->config->getAppValue(self::APP, 'email_pilot_uids', '')),
        );
    }

    // ---- writes ----

    /**
     * Store an explicit choice, or delete it for 'default'. Callers enforce the floor
     * for single-project changes; a bulk change may store a level below the floor,
     * which is then clamped while the floor applies (spec §2.5).
     */
    public function setOverride(string $uid, int $collectiveId, string $level): void {
        if ($level === 'default') {
            $this->config->deleteUserValue($uid, self::APP, EmailPreferencePolicy::key($collectiveId));
            return;
        }
        $level = EmailPreferencePolicy::parseLevel($level);
        if ($level !== null) {
            $this->config->setUserValue($uid, self::APP, EmailPreferencePolicy::key($collectiveId), $level);
        }
    }

    /** @param array{global?:string, personalNow?:bool} $changes already validated */
    public function saveSettings(string $uid, array $changes): void {
        if (isset($changes['global'])) {
            $this->config->setUserValue($uid, self::APP, EmailPreferencePolicy::KEY_GLOBAL, $changes['global']);
        }
        if (isset($changes['personalNow'])) {
            $this->config->setUserValue($uid, self::APP, EmailPreferencePolicy::KEY_PERSONAL_NOW, $changes['personalNow'] ? '1' : '0');
        }
    }
}

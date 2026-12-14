<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Listeners;

use OCA\ProjectHub\Service\EmailPreferencePolicy;
use OCP\Activity\IManager as IActivityManager;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\IConfig;
use OCP\User\Events\UserFirstTimeLoggedInEvent;
use Psr\Log\LoggerInterface;

/**
 * New-member defaults (owner decision 2026-12-02): on a person's very first Nextcloud login every
 * notification starts off. ProjectHub email goes globally off, and every Activity type is set to
 * neither email nor in-app notify. They are explicit per-user values, so they never touch existing
 * members, and the person can switch any of them back on in their settings.
 *
 * Tier needs nothing here: nobody is made active on joining (only "I'd Like to Participate" or the
 * Operations console add tier-active-<slug>), so a new member is an observer everywhere.
 *
 * @template-implements IEventListener<Event|UserFirstTimeLoggedInEvent>
 */
class FirstLoginDefaultsListener implements IEventListener {
    private const APP = 'projecthub';

    public function __construct(
        private IConfig $config,
        private IActivityManager $activity,
        private LoggerInterface $logger,
    ) {
    }

    public function handle(Event $event): void {
        if (!$event instanceof UserFirstTimeLoggedInEvent) {
            return;
        }
        $uid = $event->getUser()->getUID();
        try {
            foreach (self::defaults($this->activityTypes()) as [$app, $key, $value]) {
                $this->config->setUserValue($uid, $app, $key, $value);
            }
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: first-login notification defaults failed: ' . $e->getMessage(), ['exception' => $e]);
        }
    }

    /**
     * Pure: the user values to write.
     *
     * @param list<string> $activityTypes
     * @return list<array{0:string,1:string,2:string}>
     */
    public static function defaults(array $activityTypes): array {
        $out = [
            [self::APP, EmailPreferencePolicy::KEY_GLOBAL, 'off'],
            [self::APP, EmailPreferencePolicy::KEY_PERSONAL_NOW, '0'],
        ];
        foreach ($activityTypes as $type) {
            if (!is_string($type) || $type === '') {
                continue;
            }
            $out[] = ['activity', 'notify_email_' . $type, '0'];
            $out[] = ['activity', 'notify_notification_' . $type, '0'];
        }
        return $out;
    }

    /** @return list<string> */
    private function activityTypes(): array {
        $ids = [];
        foreach ($this->activity->getSettings() as $setting) {
            $ids[] = $setting->getIdentifier();
        }
        return $ids;
    }
}

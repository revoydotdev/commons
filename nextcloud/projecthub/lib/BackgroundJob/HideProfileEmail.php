<?php

declare(strict_types=1);

namespace OCA\ProjectHub\BackgroundJob;

use OCP\Accounts\IAccountManager;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;
use OCP\IConfig;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * Hourly: hide the email field on the Nextcloud profile page (/u/<uid>) of every account not yet
 * handled (owner decision 2026-12-02: members' addresses live in NocoDB, not on profiles). Each account
 * is handled once and marked with the user value projecthub/profile_email_hidden, so a person who later
 * chooses to show their own address keeps that choice. All 53 accounts were hidden by hand that day;
 * this catches every account created since.
 *
 * Uses core's ProfileManager and ProfileConfigMapper (not public API, the same calls core's
 * ProfileApiController::setVisibility makes): on the NC 35 check list.
 */
class HideProfileEmail extends TimedJob {
    public const MARK = 'profile_email_hidden';
    private const APP = 'projecthub';
    private const HIDE = 'hide';

    public function __construct(
        ITimeFactory $time,
        private IUserManager $users,
        private IConfig $config,
        private LoggerInterface $logger,
    ) {
        parent::__construct($time);
        $this->setInterval(3600);
        $this->setTimeSensitivity(IJob::TIME_INSENSITIVE);
    }

    protected function run($argument): void {
        try {
            $profiles = Server::get('OC\\Profile\\ProfileManager');
            $mapper = Server::get('OC\\Core\\Db\\ProfileConfigMapper');
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: profile email hiding unavailable: ' . $e->getMessage());
            return;
        }
        $done = 0;
        $this->users->callForAllUsers(function (IUser $user) use ($profiles, $mapper, &$done): void {
            $uid = $user->getUID();
            if ($this->config->getUserValue($uid, self::APP, self::MARK, '') === '1') {
                return;
            }
            try {
                $profiles->getProfileConfig($user, $user); // creates the row from defaults if missing
                $c = $mapper->get($uid);
                if (($c->getVisibilityMap()[IAccountManager::PROPERTY_EMAIL] ?? null) !== self::HIDE) {
                    $c->setVisibility(IAccountManager::PROPERTY_EMAIL, self::HIDE);
                    $mapper->update($c);
                }
                $this->config->setUserValue($uid, self::APP, self::MARK, '1');
                $done++;
            } catch (\Throwable $e) {
                $this->logger->warning('projecthub: hiding profile email failed for ' . $uid . ': ' . $e->getMessage());
            }
        });
        if ($done > 0) {
            $this->logger->info('projecthub: hid the profile email of ' . $done . ' account(s)');
        }
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\BackgroundJob;

use OCA\ProjectHub\Service\ActiveContactsService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;

/**
 * Hourly: bring each project's "<Group> – Active members" address book in line with its
 * tier-active group (see ActiveContactsService). Unchanged books cost reads only.
 */
class SyncActiveContacts extends TimedJob {

    public function __construct(
        ITimeFactory $time,
        private ActiveContactsService $contacts,
    ) {
        parent::__construct($time);
        $this->setInterval(3600);
        $this->setTimeSensitivity(IJob::TIME_INSENSITIVE);
    }

    protected function run($argument): void {
        $this->contacts->syncAll();
    }
}

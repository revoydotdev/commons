<?php

declare(strict_types=1);

namespace OCA\ProjectHub\BackgroundJob;

use OCA\ProjectHub\Meeting\MeetingReminderService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;
use Psr\Log\LoggerInterface;

/** Every 5 minutes: meeting "scheduled", 24 h and 1 h notices (see MeetingReminderService). */
class MeetingReminders extends TimedJob {
    public function __construct(
        ITimeFactory $time,
        private MeetingReminderService $meetings,
        private LoggerInterface $logger,
    ) {
        parent::__construct($time);
        $this->setInterval(300);
        $this->setTimeSensitivity(IJob::TIME_SENSITIVE);
    }

    protected function run($argument): void {
        $sent = $this->meetings->run($this->time->getTime());
        if ($sent > 0) {
            $this->logger->info('projecthub: sent ' . $sent . ' meeting notices');
        }
    }
}

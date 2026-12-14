<?php

declare(strict_types=1);

namespace OCA\ProjectHub\BackgroundJob;

use OCA\ProjectHub\Service\ReplyTokenService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;
use Psr\Log\LoggerInterface;

/**
 * Daily: delete reply-by-email tokens 30 days after they expired, and the
 * reply records no live token can still produce (spec WP 3-A, reply §8).
 */
class PurgeReplyTokens extends TimedJob {

    public function __construct(
        ITimeFactory $time,
        private ReplyTokenService $tokens,
        private LoggerInterface $logger,
    ) {
        parent::__construct($time);
        $this->setInterval(86400);
        $this->setTimeSensitivity(IJob::TIME_INSENSITIVE);
    }

    protected function run($argument): void {
        $removed = $this->tokens->purge($this->time->getTime());
        if ($removed > 0) {
            $this->logger->info('projecthub: purged ' . $removed . ' expired reply tokens');
        }
    }
}

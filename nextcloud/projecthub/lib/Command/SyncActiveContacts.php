<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\ActiveContactsPolicy;
use OCA\ProjectHub\Service\ActiveContactsService;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:contacts:sync [--group=proj-x] [--dry-run]
 * Sync the per-working-group "Active members" address books now (the hourly job does the same).
 * --dry-run prints what would change and writes nothing.
 */
class SyncActiveContacts extends Command {
    public function __construct(private ActiveContactsService $contacts) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:contacts:sync')
            ->setDescription('Sync the read-only "<Group> – Active members" address books from the tier-active groups')
            ->addOption('group', 'g', InputOption::VALUE_REQUIRED, 'Only this project group, e.g. proj-podcast-working-group')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Print what would change without writing');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $dryRun = (bool)$input->getOption('dry-run');
        $group = $input->getOption('group');

        if (is_string($group) && $group !== '') {
            if (ActiveContactsPolicy::slugFor($group) === null) {
                $output->writeln('<error>--group must be a project group such as proj-<slug></error>');
                return 1;
            }
            $report = $this->contacts->syncGroup($group, $dryRun);
            $this->print($output, $report);
            return in_array($report['status'] ?? '', ['owner-missing'], true) ? 1 : 0;
        }

        $result = $this->contacts->syncAll($dryRun);
        if (!$result['ownerExists']) {
            $output->writeln('<error>Contacts owner "' . $result['owner'] . '" does not exist (app config projecthub/contacts_owner); nothing synced</error>');
            return 1;
        }
        foreach ($result['groups'] as $report) {
            $this->print($output, $report);
        }
        foreach ($result['removed'] as $uri) {
            $output->writeln(($dryRun ? 'dry-run: would remove ' : 'removed ') . $uri . ' (no collective for its group)');
        }
        return 0;
    }

    /** @param array<string, mixed> $r */
    private function print(OutputInterface $output, array $r): void {
        $line = sprintf('%s  %s  [%s]', (string)($r['group'] ?? ''), (string)($r['book'] ?? ''), (string)($r['status'] ?? ''));
        if (isset($r['cards'])) {
            $line .= sprintf('  cards +%d ~%d -%d', $r['cards']['create'], $r['cards']['update'], $r['cards']['delete']);
        }
        if (isset($r['shares']) && ($r['shares']['add'] !== [] || $r['shares']['remove'] !== [])) {
            $line .= sprintf('  shares +%d -%d', count($r['shares']['add']), count($r['shares']['remove']));
        }
        $output->writeln($line);
    }
}

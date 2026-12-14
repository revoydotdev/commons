<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\GroupAdminException;
use OCA\ProjectHub\Service\GroupAdminService;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:rename-group <collectiveId> <new name> --as=<global admin uid> [--apply]
 * The same rename as Group options → Manage (Collective, Files folder, Talk chat, Deck board,
 * calendar), for a global admin acting from the shell. Dry run unless --apply.
 */
class RenameGroup extends Command {
    public function __construct(private GroupAdminService $groups) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:rename-group')
            ->setDescription('Rename a project group and its linked resources, as Group options → Manage does (dry run unless --apply)')
            ->addArgument('id', InputArgument::REQUIRED, 'Collective id')
            ->addArgument('name', InputArgument::REQUIRED, 'New name')
            ->addOption('as', null, InputOption::VALUE_REQUIRED, 'A global admin uid to act as')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Rename (default is a dry run)');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $uid = (string)$input->getOption('as');
        if (!$this->groups->isAdmin($uid)) {
            $output->writeln('<error>--as must name a global admin</error>');
            return 1;
        }
        $id = (int)$input->getArgument('id');
        $name = trim((string)$input->getArgument('name'));
        $group = $this->groups->getGroup($uid, $id);
        if ($group === null || $name === '') {
            $output->writeln('<error>no such group, or empty name</error>');
            return 1;
        }
        $output->writeln(sprintf('%s: "%s" -> "%s"', $input->getOption('apply') ? 'RENAME' : 'DRY RUN', $group['name'], $name));
        if (!$input->getOption('apply')) {
            return 0;
        }
        try {
            $res = $this->groups->updateGroup($uid, $id, ['name' => $name]);
        } catch (GroupAdminException $e) {
            $output->writeln('<error>' . $e->getMessage() . '</error>');
            return 1;
        }
        $output->writeln(json_encode($res['renamed'], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
        return 0;
    }
}

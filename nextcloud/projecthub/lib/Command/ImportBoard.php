<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\BoardImporter;
use OCA\ProjectHub\Service\BoardImportPlanner;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:import-board --bundle=<file|dir> [--dry-run] [--update] [--fallback-user=cms-svc]
 * occ projecthub:import-board --rollback [--bundle=<file|dir>] [--dry-run] [--include-native-comments]
 *
 * Imports Basecamp messages and comments (JSON bundles from server/scripts/exportBasecampBoard.mjs)
 * into each project's Message Board. Silent by construction (see BoardImporter), idempotent
 * through the ph_board_import ledger, and reversible with --rollback. Dry run changes nothing.
 */
class ImportBoard extends Command {

    public function __construct(private BoardImporter $importer) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:import-board')
            ->setDescription('Import Basecamp message-board posts and comments into the ProjectHub Message Board (silent, idempotent, reversible)')
            ->addOption('bundle', null, InputOption::VALUE_REQUIRED, 'Bundle JSON file, or a directory of them')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Report what would happen; write nothing')
            ->addOption('update', null, InputOption::VALUE_NONE, 'Also refresh subject/body of items already imported')
            ->addOption('fallback-user', null, InputOption::VALUE_REQUIRED, 'Author used when no Nextcloud account matches the Basecamp creator', 'cms-svc')
            ->addOption('author-map', null, InputOption::VALUE_REQUIRED, 'JSON {"overrides":{"<basecamp person id>":"<nc uid>"}} for people name matching cannot resolve')
            ->addOption('rollback', null, InputOption::VALUE_NONE, 'Remove exactly the imported items (all, or only the collectives in --bundle)')
            ->addOption('include-native-comments', null, InputOption::VALUE_NONE, 'With --rollback: also delete comments people added to imported posts (default keeps such posts)')
            ->addOption('json-out', null, InputOption::VALUE_REQUIRED, 'Write the full report as JSON to this path');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $dry = (bool)$input->getOption('dry-run');
        if (!$this->importer->ledgerExists()) {
            $output->writeln('<error>ph_board_import is missing: run "occ upgrade" so the projecthub migration creates it.</error>');
            return 2;
        }
        $bundles = [];
        $errors = 0;
        $path = $input->getOption('bundle');
        if (is_string($path) && $path !== '') {
            foreach ($this->files($path) as $file) {
                $data = json_decode((string)file_get_contents($file), true);
                $problems = BoardImportPlanner::validateBundle($data);
                if ($problems !== []) {
                    $errors++;
                    $output->writeln('<error>' . basename($file) . ': ' . implode('; ', $problems) . '</error>');
                    continue;
                }
                $bundles[$file] = $data;
            }
        }

        if ($input->getOption('rollback')) {
            $cids = $bundles === [] ? null : array_values(array_unique(array_map(static fn(array $b): int => (int)$b['collectiveId'], $bundles)));
            if ($errors > 0) {
                return 1;
            }
            $r = $this->importer->rollback($cids, $dry, (bool)$input->getOption('include-native-comments'));
            $output->writeln(sprintf('%s %d announcement(s), %d comment(s)%s', $dry ? 'would remove' : 'removed', $r['announcements'], $r['comments'], $cids === null ? ' (all imports)' : ' in collective(s) ' . implode(',', $cids)));
            if ($r['keptBecauseNativeComments'] !== []) {
                $output->writeln('<comment>kept (people commented on them): announcement ids ' . implode(',', $r['keptBecauseNativeComments']) . '</comment>');
            }
            return 0;
        }

        if ($bundles === []) {
            $output->writeln('<error>--bundle=<file|dir> is required (or use --rollback)</error>');
            return 2;
        }
        $authorMap = [];
        $mapFile = $input->getOption('author-map');
        if (is_string($mapFile) && $mapFile !== '') {
            $decoded = json_decode((string)@file_get_contents($mapFile), true);
            if (!is_array($decoded)) {
                $output->writeln('<error>--author-map is not readable JSON</error>');
                return 2;
            }
            $authorMap = is_array($decoded['overrides'] ?? null) ? $decoded['overrides'] : [];
        }
        $batch = 'import-' . gmdate('Ymd-His');
        $report = [];
        foreach ($bundles as $file => $bundle) {
            try {
                $r = $this->importer->import($bundle, (string)$input->getOption('fallback-user'), $dry, (bool)$input->getOption('update'), $batch, $authorMap);
            } catch (\Throwable $e) {
                $errors++;
                $output->writeln('<error>' . basename($file) . ': ' . $e->getMessage() . ' (project rolled back)</error>');
                continue;
            }
            $report[] = $r;
            if ($r['skipped'] !== null) {
                $output->writeln(sprintf('<comment>%-34s collective %-3d SKIPPED: %s</comment>', (string)$r['bcProject'], $r['collectiveId'], $r['skipped']));
                continue;
            }
            $output->writeln(sprintf(
                '%-34s collective %-3d messages +%d (=%d) comments +%d (=%d) authors %d matched (%d map, %d email, %d name) / %d fallback  groups: %s',
                (string)$r['bcProject'], $r['collectiveId'], $r['messages']['new'], $r['messages']['existing'],
                $r['comments']['new'], $r['comments']['existing'], $r['authors']['matched'], $r['authors']['byMap'], $r['authors']['byEmail'], $r['authors']['byName'], $r['authors']['fallback'], implode(',', $r['groups']),
            ));
        }
        $sum = static fn(string $a, string $b): int => array_sum(array_map(static fn(array $r): int => (int)($r[$a][$b] ?? 0), $report));
        $output->writeln(sprintf(
            '%d project(s): %d new message(s), %d new comment(s), %d already imported. %s',
            count($report), $sum('messages', 'new'), $sum('comments', 'new'), $sum('messages', 'existing') + $sum('comments', 'existing'),
            $dry ? 'Dry run: nothing changed.' : 'Done. No notifications were sent.',
        ));
        $out = $input->getOption('json-out');
        if (is_string($out) && $out !== '') {
            file_put_contents($out, json_encode(['dryRun' => $dry, 'projects' => $report], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
        }
        return $errors > 0 ? 1 : 0;
    }

    /** @return list<string> */
    private function files(string $path): array {
        if (is_dir($path)) {
            $f = glob(rtrim($path, '/') . '/*.json') ?: [];
            $f = array_values(array_filter($f, static fn(string $x): bool => basename($x) !== 'index.json'));
            sort($f);
            return $f;
        }
        return [$path];
    }
}

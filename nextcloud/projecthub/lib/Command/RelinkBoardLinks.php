<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\RelinkPolicy as Policy;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:relink-board-links <json|@file> [--apply] [--limit=N] [--ledger=path]
 * Rewrites Basecamp URLs left in migrated Message Board posts (both announcement columns)
 * and their comments, using a reviewed {url: {action, replacement}} map. Dry run by default.
 * Writes are direct, message-guarded UPDATEs (no comment events, so nobody is notified),
 * and each changed row's old text goes to the ledger so it can be restored. Idempotent:
 * a re-run finds nothing left to rewrite.
 */
class RelinkBoardLinks extends Command {
    public function __construct(
        private IDBConnection $db,
        private IConfig $config,
    ) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:relink-board-links')
            ->setDescription('Rewrite Basecamp links in migrated Message Board posts/comments from a reviewed map (dry run unless --apply)')
            ->addArgument('map', InputArgument::REQUIRED, 'JSON object {url: {action: replace|unlink|keep, replacement?}}, or @/path/to/map.json')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Write changes (default is a dry run)')
            ->addOption('limit', null, InputOption::VALUE_REQUIRED, 'Change at most N rows')
            ->addOption('ledger', null, InputOption::VALUE_REQUIRED, 'Append-only JSONL ledger (default: <datadir>/projecthub-relink-board-links.jsonl when --apply)');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $apply = (bool)$input->getOption('apply');
        $raw = (string)$input->getArgument('map');
        if (str_starts_with($raw, '@')) {
            $raw = (string)@file_get_contents(substr($raw, 1));
        }
        $map = json_decode($raw, true);
        if (!is_array($map) || ($map !== [] && array_is_list($map))) {
            $output->writeln('<error>map must be a JSON object keyed by URL</error>');
            return 2;
        }
        $problems = Policy::validateMap($map);
        if ($problems !== []) {
            foreach ($problems as $u => $why) {
                $output->writeln("<error>$why: $u</error>");
            }
            return 2;
        }
        $limit = $input->getOption('limit');
        if ($limit !== null && (!ctype_digit((string)$limit) || (int)$limit < 1)) {
            $output->writeln('<error>--limit must be a positive integer</error>');
            return 2;
        }
        $limit = $limit === null ? null : (int)$limit;
        $ledgerPath = $input->getOption('ledger');
        if (!is_string($ledgerPath) || $ledgerPath === '') {
            $ledgerPath = $apply ? rtrim((string)$this->config->getSystemValue('datadirectory', ''), '/') . '/projecthub-relink-board-links.jsonl' : null;
        }

        $targets = [
            ['announcements', 'announcement_id', 'announcement_plain_message', null],
            ['announcements', 'announcement_id', 'announcement_message', null],
            ['comments', 'id', 'message', 'announcement'],
        ];
        $tot = ['rows' => 0, 'replaced' => 0, 'unlinked' => 0, 'guard_failed' => 0];
        $unknown = [];
        foreach ($targets as [$table, $idCol, $col, $objectType]) {
            $qb = $this->db->getQueryBuilder();
            $qb->select($idCol, $col)->from($table)
                ->where($qb->expr()->like($col, $qb->createNamedParameter('%basecamp.com%')));
            if ($objectType !== null) {
                $qb->andWhere($qb->expr()->eq('object_type', $qb->createNamedParameter($objectType)));
            }
            $r = $qb->executeQuery();
            $rows = $r->fetchAll();
            $r->closeCursor();
            foreach ($rows as $row) {
                $old = (string)$row[$col];
                $res = Policy::rewrite($old, $map);
                foreach ($res['unknown'] as $u) {
                    $unknown[$u] = true;
                }
                if ($res['body'] === $old) {
                    continue;
                }
                if ($limit !== null && $tot['rows'] >= $limit) {
                    break 2;
                }
                $id = (int)$row[$idCol];
                $ok = true;
                if ($apply) {
                    $u = $this->db->getQueryBuilder();
                    $n = $u->update($table)
                        ->set($col, $u->createNamedParameter($res['body']))
                        ->where($u->expr()->eq($idCol, $u->createNamedParameter($id, IQueryBuilder::PARAM_INT)))
                        ->andWhere($u->expr()->eq($col, $u->createNamedParameter($old)))
                        ->executeStatement();
                    $ok = $n === 1;
                    if ($ledgerPath !== null) {
                        $rec = ['time' => gmdate('c'), 'table' => $table, 'column' => $col, 'id' => $id, 'ok' => $ok,
                            'replaced' => $res['replaced'], 'unlinked' => $res['unlinked'], 'old' => $old, 'new' => $res['body']];
                        file_put_contents($ledgerPath, json_encode($rec, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
                    }
                }
                $tot['rows']++;
                $tot['replaced'] += $res['replaced'];
                $tot['unlinked'] += $res['unlinked'];
                if (!$ok) {
                    $tot['guard_failed']++;
                }
                $output->writeln(sprintf('%s %s#%d %s: replaced %d, unlinked %d%s', $apply ? 'applied' : 'would change',
                    $table, $id, $col, $res['replaced'], $res['unlinked'], $ok ? '' : ' (row changed meanwhile; skipped)'),
                    OutputInterface::VERBOSITY_VERBOSE);
            }
        }
        foreach (array_keys($unknown) as $u) {
            $output->writeln('not in map (left as is): ' . $u, OutputInterface::VERBOSITY_VERBOSE);
        }
        $output->writeln(sprintf('%s: rows %d, links replaced %d, unlinked %d, unmapped urls %d, guard failures %d',
            $apply ? 'Applied' : 'Dry run (nothing written)', $tot['rows'], $tot['replaced'], $tot['unlinked'], count($unknown), $tot['guard_failed']));
        return $tot['guard_failed'] > 0 ? 1 : 0;
    }
}

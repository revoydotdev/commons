<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\AttachFilesPolicy as Policy;
use OCA\ProjectHub\Service\BoardImporter;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\NotFoundException;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IURLGenerator;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:attach-board-files <json|@file> [--apply] [--limit=N] [--user=cms-svc] [--ledger=path]
 *
 * Attaches migrated Basecamp files to their migrated Message Board posts and comments:
 * COPIES the file into <groupfolder>/.Message Board Files/<announcementId>/ (never moves or
 * deletes the source) and puts an internal /index.php/f/<fileId> link in the body. No public
 * shares. Dry run is the default; --apply writes. Idempotent.
 */
class AttachBoardFiles extends Command {

    public function __construct(
        private IDBConnection $db,
        private IRootFolder $rootFolder,
        private IURLGenerator $urls,
        private IConfig $config,
    ) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:attach-board-files')
            ->setDescription('Copy migrated Basecamp files into the project folder and link them from their Message Board posts/comments (dry run unless --apply)')
            ->addArgument('rows', InputArgument::REQUIRED, 'JSON array of {bc_kind,bc_id,groupfolder_id,source_path,filename,sha256}, or @/path/to/file.json')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Write changes (default is a dry run)')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Explicit dry run (the default); conflicts with --apply')
            ->addOption('limit', null, InputOption::VALUE_REQUIRED, 'Process at most N rows')
            ->addOption('user', null, InputOption::VALUE_REQUIRED, 'Nextcloud user whose view of the group folder is used (needs write access)', 'cms-svc')
            ->addOption('ledger', null, InputOption::VALUE_REQUIRED, 'Append-only JSONL ledger path (default: <datadir>/projecthub-attach-board-files.jsonl when --apply)');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $apply = (bool)$input->getOption('apply');
        if ($apply && $input->getOption('dry-run')) {
            $output->writeln('<error>--apply and --dry-run are mutually exclusive</error>');
            return 2;
        }
        $raw = (string)$input->getArgument('rows');
        if (str_starts_with($raw, '@')) {
            $raw = (string)@file_get_contents(substr($raw, 1));
        }
        $rows = json_decode($raw, true);
        if (!is_array($rows) || !array_is_list($rows)) {
            $output->writeln('<error>rows must be a JSON array</error>');
            return 2;
        }
        $limit = $input->getOption('limit');
        if ($limit !== null) {
            if (!ctype_digit((string)$limit) || (int)$limit < 1) {
                $output->writeln('<error>--limit must be a positive integer</error>');
                return 2;
            }
            $rows = array_slice($rows, 0, (int)$limit);
        }
        $ledgerPath = $input->getOption('ledger');
        if (!is_string($ledgerPath) || $ledgerPath === '') {
            $ledgerPath = $apply ? rtrim((string)$this->config->getSystemValue('datadirectory', ''), '/') . '/projecthub-attach-board-files.jsonl' : null;
        }
        $uid = (string)$input->getOption('user');

        $records = [];
        foreach ($rows as $i => $row) {
            $rec = $this->one($row, $uid, $apply);
            $rec = ['row' => $i, 'dryRun' => !$apply, 'time' => gmdate('c')] + $rec;
            $records[] = $rec;
            if ($ledgerPath !== null) {
                file_put_contents($ledgerPath, json_encode($rec, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
            }
            $output->writeln(sprintf(
                '#%d %s %s %s%s%s',
                $i, (string)($row['bc_kind'] ?? '?'), (string)($row['bc_id'] ?? '?'), $rec['outcome'],
                !empty($rec['copied']) ? ' (copied)' : '',
                isset($rec['error']) ? ': ' . $rec['error'] : '',
            ), OutputInterface::VERBOSITY_VERBOSE);
        }
        $s = Policy::summarize($records);
        $output->writeln(sprintf(
            '%s: copied %d, linked %d, replaced %d, already %d, unmatched %d, error %d',
            $apply ? 'Applied' : 'Dry run (nothing written)', $s['copied'], $s['linked'], $s['replaced'], $s['already'], $s['unmatched'], $s['error'],
        ));
        return $s['error'] > 0 ? 1 : 0;
    }

    /** @return array<string, mixed> ledger record */
    private function one(mixed $row, string $uid, bool $apply): array {
        $problems = Policy::validateRow($row);
        if ($problems !== []) {
            return ['outcome' => 'error', 'error' => 'invalid row: ' . implode('; ', $problems), 'input' => $row];
        }
        $kind = (string)$row['bc_kind'];
        $bcId = (string)$row['bc_id'];
        $base = ['bc_kind' => $kind, 'bc_id' => $bcId, 'filename' => $row['filename'], 'sha256' => strtolower((string)$row['sha256'])];
        try {
            $hit = $this->ledgerRow($kind, $bcId);
            if ($hit === null) {
                return $base + ['outcome' => 'unmatched'];
            }
            [$ncId, $annId] = $hit;
            $base += ['announcement_id' => $annId, 'nc_id' => $ncId];

            $folder = $this->groupFolder($uid, (int)$row['groupfolder_id']);
            $src = $folder->get((string)Policy::cleanPath((string)$row['source_path']));
            if (!$src instanceof File) {
                return $base + ['outcome' => 'error', 'error' => 'source is not a file'];
            }
            $sha = strtolower((string)$row['sha256']);
            if ($this->sha($src) !== $sha) {
                return $base + ['outcome' => 'error', 'error' => 'source sha256 does not match the row'];
            }

            $dir = $this->destDir($folder, $annId, $apply);
            $existing = [];
            $name = Policy::cleanName((string)$row['filename']);
            if ($dir !== null) {
                foreach ([$name, Policy::clashName($name, $bcId)] as $n) {
                    if ($dir->nodeExists($n)) {
                        $node = $dir->get($n);
                        $existing[$n] = $node instanceof File ? $this->sha($node) : 'not-a-file';
                    }
                }
            }
            $dest = Policy::destination($name, $bcId, $sha, $existing);
            if ($dest['action'] === 'conflict') {
                return $base + ['outcome' => 'error', 'error' => 'destination name taken by different content, twice'];
            }
            $copied = false;
            $fileId = null;
            if ($dest['action'] === 'exists' && $dir !== null) {
                $fileId = $dir->get($dest['name'])->getId();
            } elseif ($apply && $dir !== null) {
                $in = $src->fopen('r');
                try {
                    $new = $dir->newFile($dest['name'], $in);
                } finally {
                    if (is_resource($in)) {
                        fclose($in);
                    }
                }
                $fileId = $new->getId();
                $copied = true;
            } else {
                $copied = true; // dry run: would copy
            }
            $url = $this->urls->getAbsoluteURL('/index.php/f/' . ($fileId ?? 'NEW'));
            $base += ['dest' => Policy::DEST_DIR . '/' . $annId . '/' . $dest['name'], 'file_id' => $fileId, 'url' => $url, 'copied' => $copied];

            $r = $kind === 'message'
                ? $this->linkMessage($ncId, (string)$row['filename'], $url, $apply)
                : $this->linkComment($ncId, (string)$row['filename'], $url, $apply);
            return $base + $r;
        } catch (\Throwable $e) {
            return $base + ['outcome' => 'error', 'error' => get_class($e) . ': ' . $e->getMessage()];
        }
    }

    /** @return array{0:int,1:int}|null [nc_id, announcement_id] */
    private function ledgerRow(string $kind, string $bcId): ?array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('nc_id', 'announcement_id')->from(BoardImporter::LEDGER)
            ->where($qb->expr()->eq('bc_kind', $qb->createNamedParameter($kind)))
            ->andWhere($qb->expr()->eq('bc_id', $qb->createNamedParameter($bcId)))
            ->setMaxResults(1);
        $r = $qb->executeQuery();
        $row = $r->fetch();
        $r->closeCursor();
        if ($row === false) {
            return null;
        }
        $nc = (int)$row['nc_id'];
        return [$nc, $kind === 'message' ? $nc : (int)$row['announcement_id']];
    }

    /** The user's view of the group folder, verified to really be that group folder (as DocumentsService does). */
    private function groupFolder(string $uid, int $folderId): Folder {
        $qb = $this->db->getQueryBuilder();
        $qb->select('mount_point')->from('group_folders')
            ->where($qb->expr()->eq('folder_id', $qb->createNamedParameter($folderId, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)));
        $r = $qb->executeQuery();
        $mp = $r->fetchOne();
        $r->closeCursor();
        if (!is_string($mp) || $mp === '') {
            throw new \RuntimeException('unknown groupfolder ' . $folderId);
        }
        $node = $this->rootFolder->getUserFolder($uid)->get($mp);
        if (!$node instanceof Folder
            || !str_ends_with((string)$node->getStorage()->getId(), '__groupfolders/' . $folderId . '/')) {
            throw new \RuntimeException('groupfolder ' . $folderId . ' is not mounted for ' . $uid);
        }
        return $node;
    }

    /** ".Message Board Files/<annId>" under the root; created only when $create. */
    private function destDir(Folder $root, int $annId, bool $create): ?Folder {
        $cur = $root;
        foreach ([Policy::DEST_DIR, (string)$annId] as $seg) {
            try {
                $next = $cur->get($seg);
            } catch (NotFoundException) {
                if (!$create) {
                    return null;
                }
                $next = $cur->newFolder($seg);
            }
            if (!$next instanceof Folder) {
                throw new \RuntimeException($seg . ' exists and is not a folder');
            }
            $cur = $next;
        }
        return $cur;
    }

    private function sha(File $f): string {
        $h = hash_init('sha256');
        $s = $f->fopen('r');
        if (!is_resource($s)) {
            throw new \RuntimeException('cannot read ' . $f->getName());
        }
        hash_update_stream($h, $s);
        fclose($s);
        return hash_final($h);
    }

    /**
     * ProjectHub's board renders announcement_plain_message; announcementcenter's own UI
     * renders announcement_message. BoardImporter writes the same markdown to both, so both are updated.
     *
     * @return array<string, mixed>
     */
    private function linkMessage(int $id, string $filename, string $url, bool $apply): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('announcement_message', 'announcement_plain_message')->from('announcements')
            ->where($qb->expr()->eq('announcement_id', $qb->createNamedParameter($id, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)));
        $r = $qb->executeQuery();
        $row = $r->fetch();
        $r->closeCursor();
        if ($row === false) {
            return ['outcome' => 'unmatched', 'error' => 'announcement ' . $id . ' no longer exists'];
        }
        $plain = Policy::applyLink((string)$row['announcement_plain_message'], $filename, $url);
        $rich = Policy::applyLink((string)$row['announcement_message'], $filename, $url);
        if ($plain['outcome'] === 'already' && $rich['outcome'] === 'already') {
            return ['outcome' => 'already'];
        }
        if (!Policy::fits($plain['body']) || !Policy::fits($rich['body'])) {
            return ['outcome' => 'error', 'error' => 'body would exceed ' . Policy::BODY_MAX . ' characters'];
        }
        if ($apply) {
            $u = $this->db->getQueryBuilder();
            $u->update('announcements')
                ->set('announcement_message', $u->createNamedParameter($rich['body']))
                ->set('announcement_plain_message', $u->createNamedParameter($plain['body']))
                ->where($u->expr()->eq('announcement_id', $u->createNamedParameter($id, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)))
                ->executeStatement();
        }
        return ['outcome' => $plain['outcome'] === 'already' ? $rich['outcome'] : $plain['outcome']];
    }

    /**
     * Comments are read and written directly in oc_comments, like announcements above, for two reasons:
     * ICommentsManager::get() hydrates through Comment::setMessage() with the default 1000-character
     * cap, so it throws MessageTooLongException on any longer imported comment before we can touch
     * it; and ICommentsManager::save() fires a comment-update event, which must not re-notify anyone
     * about a years-old Basecamp comment. The UPDATE is guarded on the message we read.
     *
     * @return array<string, mixed>
     */
    private function linkComment(int $id, string $filename, string $url, bool $apply): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('message')->from('comments')
            ->where($qb->expr()->eq('id', $qb->createNamedParameter($id, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)));
        $r = $qb->executeQuery();
        $row = $r->fetch();
        $r->closeCursor();
        if ($row === false) {
            return ['outcome' => 'unmatched', 'error' => 'comment ' . $id . ' no longer exists'];
        }
        $old = (string)$row['message'];
        $res = Policy::applyLink($old, $filename, $url);
        if ($res['outcome'] === 'already') {
            return ['outcome' => 'already'];
        }
        if (!Policy::fits($res['body'])) {
            return ['outcome' => 'error', 'error' => 'body would exceed ' . Policy::BODY_MAX . ' characters'];
        }
        if ($apply) {
            $u = $this->db->getQueryBuilder();
            $n = $u->update('comments')
                ->set('message', $u->createNamedParameter($res['body']))
                ->where($u->expr()->eq('id', $u->createNamedParameter($id, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)))
                ->andWhere($u->expr()->eq('message', $u->createNamedParameter($old)))
                ->executeStatement();
            if ($n !== 1) {
                return ['outcome' => 'error', 'error' => 'comment ' . $id . ' changed while linking; re-run'];
            }
        }
        return ['outcome' => $res['outcome']];
    }
}

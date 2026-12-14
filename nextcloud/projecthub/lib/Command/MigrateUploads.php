<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Command;

use OCA\ProjectHub\Service\UploadsMigrationPlanner;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\NotFoundException;
use OCP\IDBConnection;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * occ projecthub:migrate-uploads --as=<uid> [--folder=<id|mount>] [--apply] [--manifest-out=<path>]
 *
 * Moves the loose items at the root of each group folder into Uploads/.
 *
 * Why the Node API through a user's view of the mount: Node::move() inside one
 * storage is a rename in the file cache, so the fileid is kept and everything keyed
 * on it (shares, comments, activity, tags, groupfolder ACL rules, favourites,
 * /f/<fileid> links) stays valid. A disk mv + groupfolders:scan creates new rows
 * and loses all of that. Nothing is deleted, so the trash bin is not involved and
 * versions stay attached to the same id. The groupfolders internals (MountProvider,
 * FolderManager) are not a public API and changed shape in v22, so this uses only
 * OCP and one read of the group_folders table.
 *
 * The user given by --as must see the whole folder with write access; a folder where
 * that is not so is reported and skipped. Activity is attributed to that user.
 * Dry run is the default and changes nothing.
 */
class MigrateUploads extends Command {

    public function __construct(
        private IRootFolder $rootFolder,
        private IDBConnection $db,
    ) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('projecthub:migrate-uploads')
            ->setDescription('Move loose group folder root items into Uploads/ keeping file ids (dry run unless --apply)')
            ->addOption('as', null, InputOption::VALUE_REQUIRED, 'User whose view of the group folder is used (needs full access)')
            ->addOption('folder', null, InputOption::VALUE_REQUIRED, 'Only this group folder: id or mount point name')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Perform the moves')
            ->addOption('manifest-out', null, InputOption::VALUE_REQUIRED, 'Write the JSON manifest to this path');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $uid = (string)$input->getOption('as');
        if ($uid === '') {
            $output->writeln('<error>--as=<uid> is required</error>');
            return 2;
        }
        $apply = (bool)$input->getOption('apply');
        $only = $input->getOption('folder');
        $manifest = [];
        $errors = 0;

        $userFolder = $this->rootFolder->getUserFolder($uid);
        foreach ($this->groupFolders($only) as $gf) {
            $label = $gf['mount_point'] . ' (#' . $gf['folder_id'] . ')';
            try {
                $root = $userFolder->get($gf['mount_point']);
            } catch (NotFoundException) {
                $output->writeln("<comment>skip $label: not visible to $uid</comment>");
                continue;
            }
            if (!$root instanceof Folder
                || !str_ends_with((string)$root->getStorage()->getId(), '__groupfolders/' . $gf['folder_id'] . '/')
                || !$root->isCreatable() || !$root->isUpdateable()) {
                $output->writeln("<comment>skip $label: $uid has no full access to this group folder</comment>");
                continue;
            }

            $items = [];
            foreach ($root->getDirectoryListing() as $n) {
                $items[] = ['name' => $n->getName(), 'isDir' => $n instanceof Folder, 'fileId' => (int)$n->getId()];
            }
            $uploadsNames = [];
            $uploads = null;
            try {
                $u = $root->get('Uploads');
                if ($u instanceof Folder) {
                    $uploads = $u;
                    foreach ($u->getDirectoryListing() as $n) {
                        $uploadsNames[] = $n->getName();
                    }
                } else {
                    $output->writeln("<error>$label: 'Uploads' is a file; skipping this folder</error>");
                    $errors++;
                    continue;
                }
            } catch (NotFoundException) {
            }

            foreach (UploadsMigrationPlanner::plan($items, $uploadsNames) as $row) {
                $entry = [
                    'folder_id' => $gf['folder_id'], 'mount_point' => $gf['mount_point'],
                    'file_id' => $row['fileId'], 'type' => $row['isDir'] ? 'dir' : 'file',
                    'old_path' => $row['name'], 'new_path' => 'Uploads/' . $row['name'],
                    'action' => $row['action'], 'status' => $row['action'] === 'move' ? 'planned' : $row['action'],
                    'reason' => $row['reason'],
                ];
                if ($row['action'] === 'move' && $apply) {
                    try {
                        $uploads ??= $root->newFolder('Uploads');
                        $moved = $root->get($row['name'])->move($uploads->getPath() . '/' . $row['name']);
                        if ((int)$moved->getId() !== $row['fileId']) {
                            $entry['status'] = 'ID_CHANGED';
                            $entry['new_file_id'] = (int)$moved->getId();
                            $errors++;
                        } else {
                            $entry['status'] = 'moved';
                        }
                    } catch (\Throwable $e) {
                        $entry['status'] = 'failed';
                        $entry['reason'] = $e->getMessage();
                        $errors++;
                    }
                }
                $manifest[] = $entry;
                if ($row['action'] !== 'skip') {
                    $output->writeln(sprintf('%-9s %-24s #%-8d %s -> %s %s', $entry['status'], $gf['mount_point'], $entry['file_id'], $entry['old_path'], $entry['new_path'], $entry['reason']));
                }
            }
        }

        $moves = count(array_filter($manifest, static fn(array $m): bool => $m['action'] === 'move'));
        $conflicts = count(array_filter($manifest, static fn(array $m): bool => $m['action'] === 'conflict'));
        $output->writeln("$moves item(s) to move, $conflicts conflict(s), $errors error(s)." . ($apply ? '' : ' Dry run: nothing changed. Re-run with --apply.'));
        $path = $input->getOption('manifest-out');
        if (is_string($path) && $path !== '') {
            file_put_contents($path, json_encode(['applied' => $apply, 'as' => $uid, 'items' => $manifest], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
        }
        return $errors > 0 ? 1 : 0;
    }

    /** @return list<array{folder_id:int, mount_point:string}> */
    private function groupFolders(mixed $only): array {
        $qb = $this->db->getQueryBuilder();
        $qb->select('folder_id', 'mount_point')->from('group_folders')->orderBy('folder_id');
        $r = $qb->executeQuery();
        $rows = [];
        while (($row = $r->fetch()) !== false) {
            $rows[] = ['folder_id' => (int)$row['folder_id'], 'mount_point' => (string)$row['mount_point']];
        }
        $r->closeCursor();
        if ($only === null || $only === '') {
            return $rows;
        }
        return array_values(array_filter($rows, static fn(array $f): bool => (string)$f['folder_id'] === (string)$only || $f['mount_point'] === (string)$only));
    }
}

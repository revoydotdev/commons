<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\App\IAppManager;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IFilenameValidator;
use OCP\Files\IRootFolder;
use OCP\Files\InvalidPathException;
use OCP\Files\NotFoundException;
use OCP\Files\NotPermittedException;
use OCP\Files\Template\ITemplateManager;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\IURLGenerator;
use OCP\IUserManager;
use Psr\Log\LoggerInterface;

/**
 * Office documents (.docx/.xlsx/.pptx) in a project's group folder. Everything
 * runs through the caller's own user folder, so group folder ACLs, quota and
 * "created by" attribution are the caller's. Callers must have passed
 * ProjectAccessService::requireMember() first.
 */
class DocumentsService {

    /** type => [extension, default base name] */
    public const TYPES = [
        'docx' => ['docx', 'Untitled document'],
        'xlsx' => ['xlsx', 'Untitled spreadsheet'],
        'pptx' => ['pptx', 'Untitled presentation'],
        'odg' => ['odg', 'Untitled drawing'],
        'md' => ['md', 'Untitled note'],
        'txt' => ['txt', 'Untitled text file'],
    ];

    /**
     * Types opened by the Text app, not Collabora. They are created as empty files
     * directly (no template, no richdocuments or WOPI dependency).
     */
    public const TEXT_TYPES = ['md', 'txt'];

    private const MIMES = [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/msword',
        'application/vnd.ms-excel',
        'application/vnd.ms-powerpoint',
        'application/vnd.oasis.opendocument.text',
        'application/vnd.oasis.opendocument.spreadsheet',
        'application/vnd.oasis.opendocument.presentation',
        'application/vnd.oasis.opendocument.graphics',
        'text/markdown',
    ];

    public function __construct(
        private IRootFolder $rootFolder,
        private ITemplateManager $templates,
        private IAppManager $appManager,
        private IConfig $config,
        private IFilenameValidator $filenameValidator,
        private IURLGenerator $urlGenerator,
        private IUserManager $userManager,
        private IDBConnection $db,
        private ResourceResolver $resolver,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * Create an empty Office file in the project's group folder: at its root, or in
     * $dir (a path inside it, as the Files - Folders view shows it; missing folders are
     * created, as "New folder" does).
     *
     * @param array{id:int, name:string} $c collective from requireMember()
     * @return array{fileId:int, name:string, type:string, path:string, url:string}
     * @throws DocumentsException
     */
    public function create(string $uid, array $c, string $type, ?string $name, string $dir = ''): array {
        if (!isset(self::TYPES[$type])) {
            throw new DocumentsException('invalid_type');
        }
        $isText = in_array($type, self::TEXT_TYPES, true);
        if (!$isText && !$this->officeAvailable($uid)) {
            throw new DocumentsException('office_unavailable');
        }
        [$ext, $default] = self::TYPES[$type];
        $base = self::sanitizeName($name, $ext, $default);

        $mount = $this->groupFolderNode($uid, $c);
        $segments = self::dirSegments($dir);
        $target = $this->folderIn($mount, $segments);
        if (!$target->isCreatable()) {
            throw new DocumentsException('forbidden');
        }
        $dirPath = '/' . implode('/', array_merge([$mount->getName()], $segments));

        try {
            $fileName = $target->getNonExistingName($base . '.' . $ext);
            $this->filenameValidator->validateFilename($fileName);
        } catch (InvalidPathException) {
            throw new DocumentsException('invalid_name');
        }

        $relative = $dirPath . '/' . $fileName;
        try {
            if ($isText) {
                $node = $target->newFile($fileName, '');
            } else {
                $this->templates->createFromTemplate($relative);
                $node = $target->get($fileName);
            }
        } catch (NotPermittedException) {
            throw new DocumentsException('forbidden');
        } catch (\Throwable $e) {
            $this->logger->warning('projecthub: office create failed: ' . $e->getMessage(), ['exception' => $e]);
            throw new DocumentsException('create_failed');
        }
        if (!$node instanceof File) {
            throw new DocumentsException('create_failed');
        }

        // The richdocuments listener fills empty files. If it did not run the file is
        // 0 bytes and Collabora cannot open it: copy the app's own empty template.
        if (!$isText && $node->getSize() === 0) {
            $this->fillFromTemplate($node, $ext);
        }

        return [
            'fileId' => $node->getId(),
            'name' => $fileName,
            'type' => $type,
            'path' => $relative,
            'url' => self::officeUrl($this->filesBase(), $node->getId(), $dirPath),
        ];
    }

    /**
     * Folder names in a path inside the project folder. Rejects anything that could
     * leave it ("..", ".", empty or hidden segments, backslashes).
     *
     * @return list<string>
     * @throws DocumentsException
     */
    public static function dirSegments(string $dir): array {
        $dir = trim($dir, '/');
        if ($dir === '') {
            return [];
        }
        $out = [];
        foreach (explode('/', $dir) as $seg) {
            if ($seg === '' || str_starts_with($seg, '.') || str_contains($seg, '\\') || preg_match('/[\x00-\x1F]/', $seg)) {
                throw new DocumentsException('invalid_dir');
            }
            $out[] = $seg;
        }
        return $out;
    }

    /**
     * @param list<string> $segments
     * @throws DocumentsException
     */
    private function folderIn(Folder $mount, array $segments): Folder {
        $node = $mount;
        foreach ($segments as $seg) {
            try {
                $next = $node->get($seg);
            } catch (NotFoundException) {
                try {
                    $next = $node->newFolder($seg);
                } catch (NotPermittedException) {
                    throw new DocumentsException('forbidden');
                }
            } catch (NotPermittedException) {
                throw new DocumentsException('forbidden');
            }
            if (!$next instanceof Folder) {
                throw new DocumentsException('invalid_dir');
            }
            $node = $next;
        }
        return $node;
    }

    /**
     * Recently modified Office files anywhere in the group folder, newest first,
     * each re-checked through the caller's user folder.
     *
     * @return array{recent:list<array{name:string, type:string, url:string, ts:int, mime:string}>}
     */
    public function recent(string $uid, array $c, int $limit = 5): array {
        $folderId = $this->resolver->groupFolderId((string)$c['name'], (int)$c['id']);
        if ($folderId === null) {
            return ['recent' => []];
        }
        $storageLike = '/__groupfolders/' . $folderId . '/';
        $qb = $this->db->getQueryBuilder();
        $qb->select('f.fileid', 'f.path', 'f.mtime', 'm.mimetype')
            ->from('filecache', 'f')
            ->innerJoin('f', 'storages', 's', $qb->expr()->eq('s.numeric_id', 'f.storage'))
            ->innerJoin('f', 'mimetypes', 'm', $qb->expr()->eq('m.id', 'f.mimetype'))
            ->where($qb->expr()->like('s.id', $qb->createNamedParameter('%' . $this->db->escapeLikeParameter($storageLike), IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->like('f.path', $qb->createNamedParameter($this->db->escapeLikeParameter('files/') . '%', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->in('m.mimetype', $qb->createNamedParameter(self::MIMES, IQueryBuilder::PARAM_STR_ARRAY)))
            ->andWhere($qb->expr()->notLike('f.path', $qb->createNamedParameter('%/.%', IQueryBuilder::PARAM_STR)))
            ->orderBy('f.mtime', 'DESC')
            ->setMaxResults(60);
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();

        $userFolder = $this->rootFolder->getUserFolder($uid);
        $base = $this->filesBase();
        $recent = [];
        foreach ($rows as $row) {
            $rel = substr((string)$row['path'], strlen('files/'));
            if (in_array('.attachments', explode('/', $rel), true)) {
                continue;
            }
            try {
                if ($userFolder->getById((int)$row['fileid']) === []) {
                    continue;
                }
            } catch (\Throwable) {
                continue;
            }
            $dir = '/' . $c['name'] . (str_contains($rel, '/') ? '/' . dirname($rel) : '');
            $recent[] = [
                'name' => basename($rel),
                'type' => self::typeForMime((string)$row['mimetype']),
                'url' => self::officeUrl($base, (int)$row['fileid'], $dir),
                'ts' => (int)$row['mtime'],
                'mime' => (string)$row['mimetype'],
            ];
            if (count($recent) >= $limit) {
                break;
            }
        }
        return ['recent' => $recent];
    }

    /**
     * Data the file explorer needs besides WebDAV: the caller's mount name for the
     * project folder.
     *
     * @return array{mount:string}
     * @throws DocumentsException no_folder when the caller has no view of the group folder
     */
    public function explorer(string $uid, array $c): array {
        $mount = $this->groupFolderNode($uid, $c);
        return [
            'mount' => $mount->getName(),
        ];
    }

    /** richdocuments enabled for the user and a Collabora URL configured. */
    private function officeAvailable(string $uid): bool {
        try {
            $user = $this->userManager->get($uid);
            if (!$this->appManager->isEnabledForUser('richdocuments', $user)) {
                return false;
            }
        } catch (\Throwable) {
            return false;
        }
        return trim((string)$this->config->getAppValue('richdocuments', 'wopi_url', '')) !== '';
    }

    /** The caller's view of the group folder, verified to really be that group folder. */
    private function groupFolderNode(string $uid, array $c): Folder {
        $folderId = $this->resolver->groupFolderId((string)$c['name'], (int)$c['id']);
        if ($folderId === null) {
            throw new DocumentsException('no_folder');
        }
        try {
            $node = $this->rootFolder->getUserFolder($uid)->get((string)$c['name']);
        } catch (NotFoundException|NotPermittedException) {
            throw new DocumentsException('no_folder');
        }
        if (!$node instanceof Folder
            || !str_ends_with((string)$node->getStorage()->getId(), '__groupfolders/' . $folderId . '/')) {
            throw new DocumentsException('no_folder');
        }
        return $node;
    }

    private function fillFromTemplate(File $node, string $ext): void {
        try {
            $path = $this->appManager->getAppPath('richdocuments') . '/emptyTemplates/template.' . $ext;
            $content = is_file($path) ? file_get_contents($path) : false;
        } catch (\Throwable) {
            $content = false;
        }
        if ($content === false || $content === '') {
            try {
                $node->delete();
            } catch (\Throwable) {
            }
            throw new DocumentsException('office_unavailable');
        }
        $node->putContent($content);
    }

    private function filesBase(): string {
        try {
            return rtrim($this->urlGenerator->linkToRoute('files.view.index'), '/');
        } catch (\Throwable) {
            return rtrim(\OC::$WEBROOT . '/index.php/apps/files', '/');
        }
    }

    /** Files-app URL that opens the file in the Office viewer, keeping the folder context. */
    public static function officeUrl(string $filesBase, int $fileId, string $dir): string {
        return $filesBase . '/files/' . $fileId . '?dir=' . rawurlencode($dir) . '&openfile=true';
    }

    public static function typeForMime(string $mime): string {
        return match (true) {
            str_contains($mime, 'spreadsheet') || str_contains($mime, 'excel') => 'xlsx',
            str_contains($mime, 'presentation') || str_contains($mime, 'powerpoint') => 'pptx',
            str_contains($mime, 'graphics') => 'odg',
            $mime === 'text/markdown' => 'md',
            default => 'docx',
        };
    }

    /**
     * User text to a safe base name (no extension): forbidden characters and
     * control characters become spaces, whitespace collapses, a repeated
     * matching extension is dropped, length is capped at 100.
     */
    public static function sanitizeName(?string $raw, string $ext, string $default): string {
        $s = (string)$raw;
        $s = preg_replace('/[\x00-\x1F\x7F\/\\\\:*?"<>|]+/u', ' ', $s) ?? '';
        $s = preg_replace('/\s+/u', ' ', $s) ?? '';
        $s = trim($s);
        if (preg_match('/\.' . preg_quote($ext, '/') . '$/iu', $s) === 1) {
            $s = substr($s, 0, -(strlen($ext) + 1));
        }
        $s = trim(mb_substr($s, 0, 100), " .");
        return $s === '' ? $default : $s;
    }
}

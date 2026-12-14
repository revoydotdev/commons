<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\Files\IRootFolder;
use OCP\IDBConnection;
use OCP\IUserManager;

/**
 * Recent-activity feeds for collectives and group folders, read from
 * oc_activity and filtered to what the viewer can open.
 */
class ActivityService {

    /** @var array<string,string> userId -> display name cache */
    private array $displayNameCache = [];

    /**
     * Binary media extensions (lowercase). Uploads of these are feed noise:
     * the activity card lists documents and discussions, not raw media.
     */
    private const NOISE_MEDIA_EXTENSIONS = [
        'wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'aiff',
        'mp4', 'mov', 'mkv', 'avi', 'webm',
        'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'psd',
        'zip',
    ];

    /** Candidate activity rows examined per request (each costs one getById). */
    private const FOLDER_CANDIDATES = 60;

    public function __construct(
        private IDBConnection $db,
        private IRootFolder $rootFolder,
        private IUserManager $userManager,
    ) {}

    /**
     * Recent activity feed for each of the given collectives.
     *
     * Activity rows are scoped to the collective namespace only; we return edits,
     * adds, and deletions by any actor the collective members can access.
     * Collectives appear in each member's namespace as `/.Collectives/<name>/...`.
     *
     * Authorization is the caller's job: pass only collectives $userId may read
     * (the controller resolves them from CollectiveService::getCollectives).
     *
     * @param array $collectives  list of OCA\Collectives\Db\Collective (caller's collectives)
     * @param string $userId
     * @param int $perCollective  max items per card (default 4)
     * @return array<int, list<array{ts:int, actor:string, displayName:string, kind:string, summary:string}>>
     */
    public function getRecentFeed(array $collectives, string $userId, int $perCollective = 4): array {
        if (empty($collectives)) {
            return [];
        }

        $out = [];
        foreach ($collectives as $c) {
            $cid = (int)$c->getId();
            $name = (string)$c->getName();
            $out[$cid] = $name === '' ? [] : $this->collectiveFeed($name, $perCollective);
        }

        return $out;
    }

    /**
     * Feed for one collective identified by its name only. Used by the project
     * page, which resolves collectives through CollectivesAdapter and so has no
     * Collectives entity to pass to getRecentFeed(). Caller must have verified
     * membership.
     *
     * @return list<array{ts:int, actor:string, displayName:string, kind:string, summary:string}>
     */
    public function getFeedForName(string $name, int $limit = 15, ?string $uid = null, ?int $folderId = null): array {
        if ($name === '') {
            return [];
        }
        $limit = max(1, min(50, $limit));
        $items = $this->collectiveFeed($name, $limit);
        if ($folderId !== null && $uid !== null && $uid !== '') {
            $items = array_merge($items, $this->folderFeed($folderId, $uid, $limit));
            usort($items, static fn(array $a, array $b): int => $b['ts'] <=> $a['ts']);
            $items = array_slice($items, 0, $limit);
        }
        return $items;
    }

    /** Extensions that open in Nextcloud Office (richdocuments). */
    public const OFFICE_EXTENSIONS = ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'odg'];

    /**
     * Office and file activity inside the project's group folder.
     *
     * Rows are matched by FILE ID, never by path: activity paths are relative to
     * each affected user's own mount, so a path match would also pick up another
     * member's personal folder (or an incoming share) with the same name. Here a
     * row counts only if its object is a filecache entry on the group folder's own
     * storage. Each candidate must then be readable by the CALLER
     * (`getById() !== []`), which also honours group-folder ACLs, so a file in a
     * subfolder restricted away from the caller never appears. Rows are recorded
     * for the acting user only, so no affected-user filter is applied; per-user
     * duplicates collapse in coalesce().
     *
     * @return list<array{ts:int, actor:string, displayName:string, kind:string, summary:string}>
     */
    private function folderFeed(int $folderId, string $uid, int $limit): array {
        $prefix = 'files/';
        $qb = $this->db->getQueryBuilder();
        $qb->select('a.timestamp', 'a.user', 'a.type', 'a.object_id', 'f.path')
            ->from('activity', 'a')
            ->innerJoin('a', 'filecache', 'f', $qb->expr()->eq('f.fileid', 'a.object_id'))
            ->innerJoin('f', 'storages', 's', $qb->expr()->eq('s.numeric_id', 'f.storage'))
            ->where($qb->expr()->eq('a.app', $qb->createNamedParameter('files', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->eq('a.object_type', $qb->createNamedParameter('files', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->in('a.type', $qb->createNamedParameter(['file_created', 'file_changed'], IQueryBuilder::PARAM_STR_ARRAY)))
            ->andWhere($qb->expr()->like('s.id', $qb->createNamedParameter('%' . $this->db->escapeLikeParameter('/__groupfolders/' . $folderId . '/'), IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->like('f.path', $qb->createNamedParameter($this->db->escapeLikeParameter($prefix) . '%', IQueryBuilder::PARAM_STR)))
            ->orderBy('a.timestamp', 'DESC')
            ->setMaxResults(self::FOLDER_CANDIDATES);
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();

        $userFolder = $this->rootFolder->getUserFolder($uid);
        $canRead = static function (int $fileId) use ($userFolder): bool {
            try {
                return $userFolder->getById($fileId) !== [];
            } catch (\Throwable) {
                return false;
            }
        };

        $items = [];
        foreach (self::readableRows($rows, $prefix, $canRead) as $row) {
            $formatted = self::classifyFolderActivity((string)$row['type'], $row['rel']);
            if ($formatted === null) {
                continue;
            }
            $actor = (string)($row['user'] ?? '');
            $items[] = [
                'ts' => (int)$row['timestamp'],
                'actor' => $actor,
                'displayName' => $this->resolveDisplayName($actor),
                'kind' => $formatted['kind'],
                'summary' => $formatted['summary'],
            ];
        }
        return array_slice(self::coalesce($items), 0, $limit);
    }

    /**
     * Keep only rows the caller may read, with the path made relative to the folder
     * root. $canRead is asked once per distinct file id.
     *
     * @param list<array<string,mixed>> $rows each with object_id and path (filecache, "files/..." form)
     * @return list<array<string,mixed>> same rows plus 'rel'
     */
    public static function readableRows(array $rows, string $prefix, callable $canRead): array {
        $verdict = [];
        $out = [];
        foreach ($rows as $row) {
            $id = (int)$row['object_id'];
            $verdict[$id] ??= (bool)$canRead($id);
            if (!$verdict[$id]) {
                continue;
            }
            $row['rel'] = substr((string)$row['path'], strlen($prefix));
            $out[] = $row;
        }
        return $out;
    }

    /**
     * Turn a group-folder file activity row into a feed entry, or null to drop it.
     * $rest is the path below the folder's mount name. Hidden segments, the
     * .attachments tree, bare directory creation and binary media are dropped
     * (same noise rules as the collective feed). Office documents get their own
     * kinds so the feed can say "edited Budget.xlsx".
     *
     * @return array{kind:string, summary:string}|null
     */
    public static function classifyFolderActivity(string $type, string $rest): ?array {
        $rest = ltrim($rest, '/');
        if ($rest === '' || ($type !== 'file_created' && $type !== 'file_changed')) {
            return null;
        }
        $segments = explode('/', $rest);
        foreach ($segments as $seg) {
            if ($seg === '' || $seg[0] === '.') {
                return null;
            }
        }
        $basename = end($segments);
        $ext = strtolower(pathinfo($basename, PATHINFO_EXTENSION));
        if ($ext === '') {
            return null; // directory creation
        }
        if (in_array($ext, self::NOISE_MEDIA_EXTENSIONS, true)) {
            return null;
        }
        $created = $type === 'file_created';
        if (in_array($ext, self::OFFICE_EXTENSIONS, true)) {
            return $created
                ? ['kind' => 'office-new', 'summary' => 'created ' . $basename]
                : ['kind' => 'office-edit', 'summary' => 'edited ' . $basename];
        }
        return $created
            ? ['kind' => 'file-new', 'summary' => 'added ' . $basename]
            : ['kind' => 'file-edit', 'summary' => 'updated ' . $basename];
    }

    /**
     * Collapse bursts: Collabora autosaves write many file_changed rows. Items
     * must be newest first; an item with the same actor and summary as an
     * already kept one within $window seconds is dropped.
     *
     * @param list<array{ts:int, actor:string, summary:string}> $items
     * @return list<array>
     */
    public static function coalesce(array $items, int $window = 600): array {
        $kept = [];
        $lastSeen = [];
        foreach ($items as $it) {
            $key = $it['actor'] . "\0" . $it['summary'];
            if (isset($lastSeen[$key]) && ($lastSeen[$key] - $it['ts']) <= $window) {
                $lastSeen[$key] = $it['ts'];
                continue;
            }
            $lastSeen[$key] = $it['ts'];
            $kept[] = $it;
        }
        return $kept;
    }

    /**
     * Most recent renderable activity rows for a single collective.
     *
     * The collective's path prefix is filtered in SQL so the row limit applies
     * per collective. Filtering after the limit instead lets whichever
     * collective is busiest consume the entire buffer and starve every other
     * one — which left every card empty in production.
     *
     * @return list<array{ts:int, actor:string, displayName:string, kind:string, summary:string}>
     */
    private function collectiveFeed(string $name, int $perCollective): array {
        $prefix = '/.Collectives/' . $name . '/';
        $likePrefix = '/.Collectives/' . $this->db->escapeLikeParameter($name) . '/';

        // Over-fetch: formatActivity() drops row types this card does not render.
        $bufferLimit = max(20, $perCollective * 6);

        $qb = $this->db->getQueryBuilder();
        $qb->select('a.timestamp', 'a.user', 'a.app', 'a.type', 'a.file')
            ->from('activity', 'a')
            ->where($qb->expr()->like('a.file', $qb->createNamedParameter($likePrefix . '%', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->notLike('a.file', $qb->createNamedParameter('%/.templates/%', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->notLike('a.file', $qb->createNamedParameter('%/.templates', IQueryBuilder::PARAM_STR)))
            ->orderBy('a.timestamp', 'DESC')
            ->setMaxResults($bufferLimit);
        $r = $qb->executeQuery();

        $items = [];
        while ($row = $r->fetch()) {
            if (count($items) >= $perCollective) {
                break;
            }
            $path = (string)($row['file'] ?? '');
            // escapeLikeParameter only neutralizes LIKE wildcards, so re-check the
            // prefix exactly before trusting the row.
            if (strncmp($path, $prefix, strlen($prefix)) !== 0) {
                continue;
            }
            // Keep the leading slash, matching the old regex's capture group.
            $rest = substr($path, strlen($prefix) - 1);
            $actor = (string)($row['user'] ?? '');
            $formatted = $this->formatActivity((string)$row['type'], $rest, $actor);
            if ($formatted === null) {
                continue;
            }
            $items[] = [
                'ts' => (int)$row['timestamp'],
                'actor' => $actor,
                'displayName' => $this->resolveDisplayName($actor),
                'kind' => $formatted['kind'],
                'summary' => $formatted['summary'],
            ];
        }
        $r->closeCursor();

        return $items;
    }

    private function resolveDisplayName(string $userId): string {
        if ($userId === '' || $userId === 'postgres') {
            // 'postgres' shows up for activity generated by background/CLI
            // operations (cron, provisioning, migrations). Surface as "System".
            return 'System';
        }
        if (isset($this->displayNameCache[$userId])) {
            return $this->displayNameCache[$userId];
        }
        $u = $this->userManager->get($userId);
        $name = $u ? $u->getDisplayName() : $userId;
        $this->displayNameCache[$userId] = $name;
        return $name;
    }

    /**
     * Translate (activity type, in-collective path) into a short human phrase.
     * Returns null when the row should be skipped.
     *
     * @return array{kind:string, summary:string}|null
     */
    private function formatActivity(string $type, string $restPath, string $actor): ?array {
        $rest = ltrim($restPath, '/');
        if ($rest === '' || $rest === '/') {
            return null;
        }
        if ($this->isNoisePath($rest)) {
            return null;
        }
        $isDeleted = $type === 'file_deleted';
        $isChanged = $type === 'file_changed';
        $isCreated = $type === 'file_created';
        $isComment = str_starts_with($type, 'comment');
        if (!$isDeleted && !$isChanged && !$isCreated && !$isComment) {
            return null;
        }

        $segments = explode('/', $rest);
        $basename = end($segments);
        $isMarkdown = str_ends_with(strtolower($basename), '.md');

        // Skip pure directory creation rows — they're noise.
        if ($isCreated && !str_contains($basename, '.')) {
            return null;
        }

        // Messages/<title>.md
        if ($isMarkdown && count($segments) >= 2 && $segments[0] === 'Messages') {
            $title = $this->stripMdExt($basename);
            if ($isCreated) {
                return ['kind' => 'message-new', 'summary' => 'started discussion "' . $title . '"'];
            }
            if ($isChanged) {
                return ['kind' => 'message-edit', 'summary' => 'updated discussion "' . $title . '"'];
            }
            if ($isDeleted) {
                return ['kind' => 'message-delete', 'summary' => 'removed discussion "' . $title . '"'];
            }
        }

        // Docs & Files.md → the docs/files index page edit
        if ($isMarkdown && count($segments) === 1 && $basename === 'Docs & Files.md') {
            if ($isChanged) {
                return ['kind' => 'docs', 'summary' => 'updated Docs & Files'];
            }
            return null;
        }

        // Readme.md / project home
        if ($isMarkdown && count($segments) === 1 && $basename === 'Readme.md') {
            if ($isChanged) {
                return ['kind' => 'readme', 'summary' => 'updated the project home page'];
            }
            return null;
        }

        // Any other top-level markdown page edit
        if ($isMarkdown && count($segments) === 1) {
            $title = $this->stripMdExt($basename);
            if ($isCreated) {
                return ['kind' => 'page-new', 'summary' => 'added page "' . $title . '"'];
            }
            if ($isChanged) {
                return ['kind' => 'page-edit', 'summary' => 'edited page "' . $title . '"'];
            }
            if ($isDeleted) {
                return ['kind' => 'page-delete', 'summary' => 'removed page "' . $title . '"'];
            }
        }

        // Non-markdown files — actual uploads, attachments
        if (!$isMarkdown && count($segments) >= 1) {
            $folder = count($segments) > 1 ? implode('/', array_slice($segments, 0, -1)) : '';
            $folderLabel = $folder !== '' ? ' to ' . $folder : '';
            if ($isCreated) {
                return ['kind' => 'file-new', 'summary' => 'added ' . $basename . $folderLabel];
            }
            if ($isChanged) {
                return ['kind' => 'file-edit', 'summary' => 'updated ' . $basename];
            }
            if ($isDeleted) {
                return ['kind' => 'file-delete', 'summary' => 'removed ' . $basename];
            }
        }

        // Nested markdown page (subpage)
        if ($isMarkdown && count($segments) >= 2) {
            $title = $this->stripMdExt($basename);
            $parent = implode('/', array_slice($segments, 0, -1));
            if ($isCreated) {
                return ['kind' => 'subpage-new', 'summary' => 'added page "' . $title . '" in ' . $parent];
            }
            if ($isChanged) {
                return ['kind' => 'subpage-edit', 'summary' => 'edited "' . $title . '" in ' . $parent];
            }
        }

        // Generic comment updates in collective content.
        if ($isComment) {
            return ['kind' => 'comment', 'summary' => 'updated comment activity in ' . $basename];
        }

        return null;
    }

    /**
     * True for paths that are never shown in the feed: anything under a
     * `.attachments` segment (case-sensitive, any depth) and files whose
     * extension is in NOISE_MEDIA_EXTENSIONS.
     */
    private function isNoisePath(string $rest): bool {
        $segments = explode('/', $rest);
        if (in_array('.attachments', $segments, true)) {
            return true;
        }
        $ext = strtolower(pathinfo(end($segments), PATHINFO_EXTENSION));
        return $ext !== '' && in_array($ext, self::NOISE_MEDIA_EXTENSIONS, true);
    }

    private function stripMdExt(string $name): string {
        return preg_replace('/\.md$/i', '', $name);
    }
}

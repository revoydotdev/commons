<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\Calendar\IManager as CalendarManager;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\Files\IRootFolder;
use OCP\IDBConnection;
use OCP\IURLGenerator;

/**
 * Per-widget data for the project page. Each public method assumes the caller
 * has already passed ProjectAccessService::requireMember() and receives the
 * collective as the array that method returned.
 *
 * Resources follow the naming conventions commons-project-create.sh establishes:
 * Deck board titled like the collective, Talk room "{name} – Chat", a shared
 * calendar named like the collective. Matching ignores punctuation and case.
 */
class ProjectDataService {

    /** Activity kinds that point at wiki pages (see ActivityService::formatActivity). */
    private const PAGE_KINDS = ['docs', 'readme', 'page-new', 'page-edit', 'subpage-new', 'subpage-edit'];

    /**
     * Resource lookups already made for this request, keyed by kind and collective id. The home
     * asks for the same Deck board, Talk room, calendar and group folder from several widgets.
     *
     * @var array<string, mixed>
     */
    private array $lookups = [];

    public function __construct(
        private IDBConnection $db,
        private \OCP\IUserManager $userManager,
        private IURLGenerator $urlGenerator,
        private ActivityService $activity,
        private CalendarManager $calendarManager,
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private IRootFolder $rootFolder,
        private BoardService $board,
    ) {
    }

    /**
     * One widget's payload by name. Throws when the widget fails; the caller decides how that is
     * reported, so one failing widget never stops the others in a batch.
     *
     * @return array<string, mixed>
     */
    public function widget(string $uid, array $c, string $name): array {
        return match ($name) {
            'docs' => $this->docs($uid, $c),
            'todos' => $this->todos($uid, $c),
            'schedule' => $this->schedule($uid, $c),
            'chat' => $this->chat($uid, $c),
            'activity' => $this->activity($uid, $c),
            'assignments' => $this->assignments($uid, $c),
            'files' => $this->files($uid, $c),
            'calendar' => $this->calendar($uid, $c),
            'board' => $this->board->list($uid, $c, 3),
            'hill' => $this->hill($uid, $c),
            default => throw new \InvalidArgumentException('unknown project widget: ' . $name),
        };
    }

    /** Collectives landing page for the project, opened on its wiki tab. */
    public function wikiUrl(array $c): string {
        $slug = (string)($c['slug'] ?? '');
        $part = $slug !== '' ? $slug . '-' . (int)$c['id'] : (string)$c['name'];
        return $this->route('collectives.start.indexPath', '/index.php/apps/collectives/', ['path' => $part])
            . '?ph=wiki';
    }

    /**
     * Recently edited wiki pages, each linking to the page itself.
     *
     * @return array{recent:list<array{title:string, emoji:string, url:string, ts:int}>}
     */
    public function docs(string $uid, array $c): array {
        return ['recent' => $this->collectives->recentPages($uid, (int)$c['id'], 5)];
    }

    /**
     * The 5 most recently modified files in the collective's group folder
     * (folders, .attachments and hidden paths excluded). Rows come from the
     * file cache newest first; each candidate is then opened through the
     * caller's own user folder, so a file the caller cannot read is skipped.
     *
     * @return array{recent:list<array{name:string, url:string, ts:int, mime:string}>}
     */
    public function files(string $uid, array $c): array {
        $folderId = $this->lookup('folder', $c);
        if ($folderId === null) {
            return ['recent' => []];
        }
        // Every group folder has its OWN storage, id
        // "local::<datadir>/__groupfolders/<folderId>/", and inside it the files
        // live under "files/". (They are not under the home storage's
        // "__groupfolders/<id>/" path, which is what an earlier version queried
        // and why the widget was always empty.) All depths are searched, newest
        // first, so a change inside Recordings/<sub>/ counts.
        $prefix = 'files/';
        $storageLike = '/__groupfolders/' . $folderId . '/';

        $qb = $this->db->getQueryBuilder();
        $qb->select('f.fileid', 'f.path', 'f.mtime', 'm.mimetype')
            ->from('filecache', 'f')
            ->innerJoin('f', 'storages', 's', $qb->expr()->eq('s.numeric_id', 'f.storage'))
            ->innerJoin('f', 'mimetypes', 'm', $qb->expr()->eq('m.id', 'f.mimetype'))
            ->where($qb->expr()->like('s.id', $qb->createNamedParameter('%' . $this->db->escapeLikeParameter($storageLike), IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->like('f.path', $qb->createNamedParameter($this->db->escapeLikeParameter($prefix) . '%', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->neq('m.mimetype', $qb->createNamedParameter('httpd/unix-directory', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->notLike('f.path', $qb->createNamedParameter('%/.%', IQueryBuilder::PARAM_STR)))
            ->orderBy('f.mtime', 'DESC')
            ->setMaxResults(60);
        $rows = $this->fetchRows($qb);

        $userFolder = $this->rootFolder->getUserFolder($uid);
        $filesUrl = $this->route('files.view.index', '/index.php/apps/files/');
        $recent = [];
        foreach ($rows as $row) {
            $rel = substr((string)$row['path'], strlen($prefix));
            if (in_array('.attachments', explode('/', $rel), true)) {
                continue;
            }
            try {
                if ($userFolder->getById((int)$row['fileid']) === []) {
                    continue; // not readable by this user
                }
            } catch (\Throwable) {
                continue;
            }
            $dir = '/' . $c['name'] . (str_contains($rel, '/') ? '/' . dirname($rel) : '');
            $recent[] = [
                'name' => basename($rel),
                'url' => rtrim($filesUrl, '/') . '/files/' . (int)$row['fileid']
                    . '?dir=' . rawurlencode($dir) . '&openfile=true',
                'ts' => (int)$row['mtime'],
                'mime' => (string)$row['mimetype'],
            ];
            if (count($recent) >= 5) {
                break;
            }
        }
        return ['recent' => $recent];
    }

    /**
     * The project's Deck board id for the To-dos view. Everything else (stacks,
     * cards, permissions) the browser reads from Deck itself as the user, so
     * Deck enforces the ACL on every call.
     *
     * @return array{boardId:?int, boardUrl:?string}
     */
    public function todosRef(string $uid, array $c): array {
        $boardId = $this->lookup('deck', $c);
        if ($boardId === null) {
            return ['boardId' => null, 'boardUrl' => null];
        }
        return [
            'boardId' => $boardId,
            'boardUrl' => $this->route('deck.page.index', '/index.php/apps/deck/') . '#/board/' . $boardId,
        ];
    }

    /** @return array{open:int, overdue:int, next:list<array{id:int, title:string, due:?string, url:string}>} */
    public function todos(string $uid, array $c): array {
        $boardId = $this->lookup('deck', $c);
        if ($boardId === null) {
            return ['open' => 0, 'overdue' => 0, 'next' => []];
        }

        $qb = $this->db->getQueryBuilder();
        $qb->select('c.id', 'c.title', 'c.duedate');
        $this->applyOpenCardFilters($qb, $boardId);
        $rows = $this->fetchRows($qb);

        $now = time();
        $overdue = 0;
        foreach ($rows as $row) {
            $ts = self::utcTs($row['duedate'] ?? null);
            if ($ts !== null && $ts < $now) {
                $overdue++;
            }
        }

        $next = [];
        foreach (array_slice(self::sortByDue($rows), 0, 3) as $row) {
            $next[] = [
                'id' => (int)$row['id'],
                'title' => (string)$row['title'],
                'due' => self::isoUtc($row['duedate'] ?? null),
                'url' => $this->deckCardUrl($boardId, (int)$row['id']),
            ];
        }

        return ['open' => count($rows), 'overdue' => $overdue, 'next' => $next];
    }

    /**
     * The project's calendar as the caller sees it, for the CalDAV Schedule view.
     * Only this one calendar is ever returned; the client never lists the
     * caller's other calendars.
     *
     * @return array{href:?string, writable:bool, name:string}
     */
    public function calendar(string $uid, array $c): array {
        $found = $this->findCalendar($uid, $c);
        if ($found === null) {
            return ['href' => null, 'writable' => false, 'name' => (string)$c['name']];
        }
        $perms = $found->getPermissions();
        return [
            'href' => \OC::$WEBROOT . '/remote.php/dav/calendars/' . rawurlencode($uid) . '/' . rawurlencode((string)$found->getUri()) . '/',
            'writable' => ($perms & \OCP\Constants::PERMISSION_UPDATE) !== 0 && ($perms & \OCP\Constants::PERMISSION_CREATE) !== 0,
            'name' => (string)($found->getDisplayName() ?? $c['name']),
        ];
    }

    /** The project's calendar as the caller's own (possibly shared) copy, or null. */
    public function findCalendar(string $uid, array $c): ?\OCP\Calendar\ICalendar {
        $wanted = $this->lookup('calendar', $c);
        $legacy = ResourceResolver::normName((string)$c['name']);
        foreach ($this->calendarManager->getCalendarsForPrincipal('principals/users/' . $uid) as $calendar) {
            $uri = (string)$calendar->getUri();
            $hit = $wanted !== null
                ? ResourceResolver::matchesCalendarUri($uri, $wanted)
                : ($legacy !== '' && ResourceResolver::normName((string)($calendar->getDisplayName() ?? '')) === $legacy);
            if ($hit) {
                return $calendar;
            }
        }
        return null;
    }

    /** @return array{events:list<array{title:string, start:int, end:int, allDay:bool, url:string}>} */
    public function schedule(string $uid, array $c): array {
        $principal = 'principals/users/' . $uid;
        $wanted = $this->lookup('calendar', $c);
        $legacy = ResourceResolver::normName((string)$c['name']);
        if ($wanted === null && $legacy === '') {
            return ['events' => []];
        }

        // The resolved URI is the owner's; the caller sees a shared copy as
        // "<uri>_shared_by_<owner>". With no ACL/override hit, fall back to the
        // old display-name match.
        $uris = [];
        foreach ($this->calendarManager->getCalendarsForPrincipal($principal) as $calendar) {
            if ($wanted !== null) {
                if (ResourceResolver::matchesCalendarUri((string)$calendar->getUri(), $wanted)) {
                    $uris[] = $calendar->getUri();
                }
            } elseif (ResourceResolver::normName((string)($calendar->getDisplayName() ?? '')) === $legacy) {
                $uris[] = $calendar->getUri();
            }
        }
        if ($uris === []) {
            return ['events' => []];
        }

        $now = new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
        $query = $this->calendarManager->newQuery($principal);
        foreach ($uris as $uri) {
            $query->addSearchCalendar($uri);
        }
        $query->setTimerangeStart($now);
        $query->setTimerangeEnd($now->modify('+180 days'));
        $query->setLimit(50);

        $calendarUrl = $this->route('calendar.view.index', '/index.php/apps/calendar/');
        $events = [];
        foreach ($this->calendarManager->searchForPrincipal($query) as $hit) {
            $obj = $hit['objects'][0] ?? null;
            if (!is_array($obj)) {
                continue;
            }
            $dtStart = $obj['DTSTART'][0] ?? null;
            if (!$dtStart instanceof \DateTimeInterface) {
                continue;
            }
            $start = $dtStart->getTimestamp();
            $dtEnd = $obj['DTEND'][0] ?? null;
            $end = $dtEnd instanceof \DateTimeInterface ? $dtEnd->getTimestamp() : $start;
            $events[] = [
                'title' => (string)($obj['SUMMARY'][0] ?? ''),
                'start' => $start,
                'end' => $end,
                // All-day events carry VALUE=DATE on DTSTART (unverified against this build's search output).
                'allDay' => (($obj['DTSTART'][1]['VALUE'] ?? null) === 'DATE'),
                'url' => $calendarUrl,
            ];
        }

        usort($events, static fn(array $a, array $b): int => $a['start'] <=> $b['start']);
        return ['events' => array_slice($events, 0, 3)];
    }

    /**
     * Talk stores one counter per attendee (talk_attendees.last_read_message =
     * id of the last comment they read) and one per room (talk_rooms.last_message).
     * Both count system messages ("user_added", ...) too, so the room counter
     * alone says "unread" for a mere join. Unread here is the number of real
     * messages (comments.verb = 'comment') with an id above the caller's marker.
     *
     * `token` (room) and `deckBoardId` let the page post a card link to the room
     * and preselect the project's board in Deck's "Create a card" dialog.
     *
     * @return array{unread:int, lastAt:?int, lastActor:?string, lastSnippet:?string, token:?string, deckBoardId:?int}
     */
    public function chat(string $uid, array $c): array {
        $empty = ['unread' => 0, 'lastAt' => null, 'lastActor' => null, 'lastSnippet' => null, 'token' => null, 'deckBoardId' => null];
        $room = $this->lookup('talk', $c);
        if ($room === null) {
            return $empty;
        }
        $empty['token'] = (string)$room['token'];
        $empty['deckBoardId'] = $this->lookup('deck', $c);
        $roomId = (string)$room['id'];

        $qb = $this->db->getQueryBuilder();
        $qb->select('last_read_message')
            ->from('talk_attendees')
            ->where($qb->expr()->eq('room_id', $qb->createNamedParameter((int)$room['id'], IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('actor_type', $qb->createNamedParameter('users', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->eq('actor_id', $qb->createNamedParameter($uid, IQueryBuilder::PARAM_STR)))
            ->setMaxResults(1);
        $r = $qb->executeQuery();
        $attendee = $r->fetch();
        $r->closeCursor();
        $lastRead = $attendee !== false ? (int)($attendee['last_read_message'] ?? 0) : null;

        $qb = $this->db->getQueryBuilder();
        $qb->select('id', 'actor_type', 'actor_id', 'message', 'creation_timestamp')
            ->from('comments')
            ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('chat', IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter($roomId, IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment', IQueryBuilder::PARAM_STR)))
            ->orderBy('id', 'DESC')
            ->setMaxResults(1);
        $r = $qb->executeQuery();
        $last = $r->fetch();
        $r->closeCursor();
        if ($last === false) {
            return $empty;
        }

        $unread = 0;
        if ($lastRead !== null) {
            $qb = $this->db->getQueryBuilder();
            $qb->select($qb->func()->count('*', 'n'))
                ->from('comments')
                ->where($qb->expr()->eq('object_type', $qb->createNamedParameter('chat', IQueryBuilder::PARAM_STR)))
                ->andWhere($qb->expr()->eq('object_id', $qb->createNamedParameter($roomId, IQueryBuilder::PARAM_STR)))
                ->andWhere($qb->expr()->eq('verb', $qb->createNamedParameter('comment', IQueryBuilder::PARAM_STR)))
                ->andWhere($qb->expr()->gt('id', $qb->createNamedParameter($lastRead, IQueryBuilder::PARAM_INT)));
            $r = $qb->executeQuery();
            $unread = (int)$r->fetchOne();
            $r->closeCursor();
        }

        $actor = (string)$last['actor_id'];
        if ($last['actor_type'] === 'users') {
            $u = $this->userManager->get($actor);
            if ($u !== null) {
                $actor = $u->getDisplayName();
            }
        }
        $text = trim(preg_replace('/\s+/', ' ', (string)$last['message']) ?? '');
        $snippet = mb_strlen($text) > 120 ? mb_substr($text, 0, 119) . '…' : $text;

        return [
            'unread' => $unread,
            'lastAt' => self::utcTs($last['creation_timestamp'] ?? null),
            'lastActor' => $actor,
            'lastSnippet' => $snippet,
            'token' => $empty['token'],
            'deckBoardId' => $empty['deckBoardId'],
        ];
    }

    /** @return array{activities:list<array{ts:int, actor:string, displayName:string, kind:string, summary:string}>} */
    public function activity(string $uid, array $c): array {
        $name = (string)$c['name'];
        // Folder activity is matched by file id on the group folder's own storage
        // (null when the folder doesn't exist) and filtered to files the caller can read.
        $items = $this->activity->getFeedForName($name, 15, $uid, $this->lookup('folder', $c));

        try {
            $posts = $this->board->list($uid, $c, 5);
            foreach (($posts['posts'] ?? []) as $post) {
                $items[] = [
                    'ts' => (int)$post['ts'],
                    'actor' => (string)$post['author']['uid'],
                    'displayName' => (string)$post['author']['displayName'],
                    'kind' => 'board-post',
                    'summary' => 'posted "' . $post['subject'] . '" on the Message Board',
                    'url' => (string)$post['url'],
                ];
            }
        } catch (\Throwable) {
            // The board is optional; never let it take the feed down.
        }
        usort($items, static fn(array $a, array $b): int => $b['ts'] <=> $a['ts']);
        return ['activities' => array_slice($items, 0, 15)];
    }

    /**
     * Hill chart data from the project's Deck board. Phases come from stack
     * titles (see HillMapper); a board without all four titles is unavailable.
     *
     * @return array<string, mixed>
     */
    public function hill(string $uid, array $c): array {
        $boardId = $this->lookup('deck', $c);
        if ($boardId === null) {
            return ['available' => false];
        }
        $qb = $this->db->getQueryBuilder();
        $qb->select('s.title')->from('deck_stacks', 's')
            ->where($qb->expr()->eq('s.board_id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
        $titles = array_map(static fn(array $r): string => (string)$r['title'], $this->fetchRows($qb));
        if (!HillMapper::isAvailable($titles)) {
            return ['available' => false];
        }

        $qb = $this->db->getQueryBuilder();
        $qb->select('c.id', 'c.title', 'c.duedate')
            ->selectAlias('c.order', 'card_order')
            ->selectAlias('s.title', 'stack')
            ->from('deck_cards', 'c')
            ->innerJoin('c', 'deck_stacks', 's', $qb->expr()->eq('s.id', 'c.stack_id'))
            ->where($qb->expr()->eq('s.board_id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('c.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
        $cards = array_map(static fn(array $r): array => [
            'id' => $r['id'], 'title' => $r['title'], 'order' => $r['card_order'],
            'duedate' => self::isoUtc($r['duedate'] ?? null), 'stack' => $r['stack'],
        ], $this->fetchRows($qb));

        $out = HillMapper::build($titles, $cards, fn(int $cardId): string => $this->deckCardUrl($boardId, $cardId));
        $out['board'] = ['id' => $boardId, 'url' => $this->route('deck.page.index', '/index.php/apps/deck/') . '#/board/' . $boardId];
        return $out;
    }

    /** @return array{cards:list<array{id:int, title:string, due:?string, stack:string, url:string}>} */
    public function assignments(string $uid, array $c): array {
        $boardId = $this->lookup('deck', $c);
        if ($boardId === null) {
            return ['cards' => []];
        }

        $qb = $this->db->getQueryBuilder();
        $qb->select('c.id', 'c.title', 'c.duedate')
            ->selectAlias('s.title', 'stack')
            ->from('deck_assigned_users', 'a')
            ->innerJoin('a', 'deck_cards', 'c', $qb->expr()->eq('c.id', 'a.card_id'))
            ->innerJoin('c', 'deck_stacks', 's', $qb->expr()->eq('s.id', 'c.stack_id'))
            ->where($qb->expr()->eq('a.participant', $qb->createNamedParameter($uid, IQueryBuilder::PARAM_STR)))
            ->andWhere($qb->expr()->eq('a.type', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.board_id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.is_done_column', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
        $rows = $this->fetchRows($qb);

        $cards = [];
        foreach (array_slice(self::sortByDue($rows), 0, 10) as $row) {
            $cards[] = [
                'id' => (int)$row['id'],
                'title' => (string)$row['title'],
                'due' => self::isoUtc($row['duedate'] ?? null),
                'stack' => (string)($row['stack'] ?? ''),
                'url' => $this->deckCardUrl($boardId, (int)$row['id']),
            ];
        }
        return ['cards' => $cards];
    }

    /**
     * A resource id or row for the project, resolved once per request: the home's widgets all
     * need the same Deck board, Talk room, calendar and group folder.
     */
    private function lookup(string $kind, array $c): mixed {
        $key = $kind . ':' . (int)$c['id'];
        if (!array_key_exists($key, $this->lookups)) {
            $this->lookups[$key] = match ($kind) {
                'deck' => $this->resolver->deckBoardId($c),
                'talk' => $this->resolver->talkRoom($c),
                'calendar' => $this->resolver->calendarUri($c),
                'folder' => $this->resolver->groupFolderId((string)$c['name'], (int)$c['id']),
            };
        }
        return $this->lookups[$key];
    }

    /** Open = not archived, not deleted, and not in the board's done column. */
    private function applyOpenCardFilters(IQueryBuilder $qb, int $boardId): void {
        $qb->from('deck_cards', 'c')
            ->innerJoin('c', 'deck_stacks', 's', $qb->expr()->eq('s.id', 'c.stack_id'))
            ->where($qb->expr()->eq('s.board_id', $qb->createNamedParameter($boardId, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)))
            ->andWhere($qb->expr()->eq('s.is_done_column', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.archived', $qb->createNamedParameter(false, IQueryBuilder::PARAM_BOOL)))
            ->andWhere($qb->expr()->eq('c.deleted_at', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
    }

    /** @return list<array<string, mixed>> */
    private function fetchRows(IQueryBuilder $qb): array {
        $r = $qb->executeQuery();
        $rows = $r->fetchAll();
        $r->closeCursor();
        return $rows;
    }

    /**
     * Cards with a due date first (soonest first), undated cards last, then by id.
     *
     * @param list<array<string, mixed>> $rows
     * @return list<array<string, mixed>>
     */
    private static function sortByDue(array $rows): array {
        usort($rows, static function (array $a, array $b): int {
            $ta = self::utcTs($a['duedate'] ?? null) ?? PHP_INT_MAX;
            $tb = self::utcTs($b['duedate'] ?? null) ?? PHP_INT_MAX;
            return $ta !== $tb ? $ta <=> $tb : (int)$a['id'] <=> (int)$b['id'];
        });
        return $rows;
    }

    private function deckCardUrl(int $boardId, int $cardId): string {
        return $this->route('deck.page.index', '/index.php/apps/deck/')
            . '#/board/' . $boardId . '/card/' . $cardId;
    }

    /** linkToRoute with a webroot-prefixed fallback when the route is unknown. */
    private function route(string $name, string $fallbackPath, array $params = []): string {
        try {
            return $this->urlGenerator->linkToRoute($name, $params);
        } catch (\Throwable) {
            return \OC::$WEBROOT . $fallbackPath;
        }
    }

    /** Unix timestamp for a UTC "Y-m-d H:i:s" column value, or null. */
    private static function utcTs(mixed $raw): ?int {
        if (!is_string($raw) || $raw === '') {
            return null;
        }
        try {
            return (new \DateTimeImmutable($raw, new \DateTimeZone('UTC')))->getTimestamp();
        } catch (\Exception) {
            return null;
        }
    }

    private static function isoUtc(mixed $raw): ?string {
        $ts = self::utcTs($raw);
        return $ts === null ? null : gmdate(\DATE_ATOM, $ts);
    }
}

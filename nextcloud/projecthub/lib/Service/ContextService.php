<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IURLGenerator;

/**
 * Reverse lookup: which project (if any) does an object in another app belong
 * to? Forward matching is ResourceResolver's; this only compares its results
 * with the object the caller is looking at, so the two cannot disagree.
 *
 * Only the caller's own collectives are searched, so a non-member gets null
 * exactly like an object that belongs to no project.
 */
class ContextService {

    /** Tab key => label, in display order. chat leaves the hub. No Wiki tab: wiki pages
     *  are reached from Files. */
    public const TABS = [
        'home' => 'Home',
        'files' => 'Files - Folders',
        'todos' => 'To-Dos',
        'schedule' => 'Calendar',
        'board' => 'Message Board',
        'chat' => 'Talk',
    ];

    public function __construct(
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private ProjectDataService $data,
        private IURLGenerator $urlGenerator,
        private \OCP\IConfig $config,
        private MembersService $members,
    ) {
    }

    /** @var array<int, array<string, mixed>|null> talkRoom() by collective id, for the current lookup() only */
    private array $roomMemo = [];

    /**
     * For Talk's Schedule a Meeting calendar list: the calendar URIs (as stored for their
     * owner) of every archived group the user belongs to, which Talk must hide, and the
     * calendar of the group whose Talk room is $token, which Talk preselects.
     *
     * @return array{archived:list<string>, project:?string, active:?list<string>}
     */
    public function talkCalendars(string $uid, string $token): array {
        $archivedIds = \OCA\ProjectHub\Controller\HomeController::parseIdList(
            $this->config->getAppValue('projecthub', 'archived_projects', ''),
        );
        $archived = [];
        $project = null;
        $projectId = null;
        $list = $this->collectives->listForUser($uid);
        try {
            $this->resolver->groupsForMany(array_map(static fn(array $c): int => $c['id'], $list));
        } catch (\Throwable) {
            // groupsFor() falls back to one query per collective.
        }
        foreach ($list as $c) {
            $isArchived = in_array((int)$c['id'], $archivedIds, true);
            if (!$isArchived && ($project !== null || $token === '')) {
                continue;
            }
            $uri = $this->resolver->calendarUri($c);
            if ($uri === null) {
                continue;
            }
            if ($isArchived) {
                $archived[] = $uri;
                continue;
            }
            $room = $this->resolver->talkRoom($c);
            if ($room !== null && $room['token'] === $token) {
                $project = $uri;
                $projectId = (int)$c['id'];
            }
        }
        // Set Up a Meeting's "All Active Members": the group's chairs and active members (uids), or
        // null when the room is not a project room (Talk then offers everyone in the conversation).
        // Also null when the project has no proj-* group (All Members, Admin) or nobody active yet:
        // an empty list made the dialog default to inviting no one, and meetings went out silently to
        // nobody (2026-12-08, All Members' January General Business Meeting; 46 of 50 groups had no
        // active members).
        $active = null;
        if ($projectId !== null) {
            try {
                $group = $this->members->groupFor($projectId);
                // Whether the group HAS active members is decided without the global admins (who are
                // active everywhere); otherwise every group would look active and invite only them.
                if ($group !== null && $this->members->chairsAndActive($group, false) !== []) {
                    $active = array_column($this->members->chairsAndActive($group), 'uid');
                }
            } catch (\Throwable) {
                $active = null;
            }
        }
        // projectId: Talk links a group-calendar meeting to this group's Calendar page instead of the stock Calendar app.
        return ['archived' => array_values(array_unique($archived)), 'project' => $project, 'projectId' => $projectId, 'active' => $active];
    }

    /**
     * @param string $app collectives|spreed|files|deck|calendar
     * @param string $ref collective id | room token | folder path | board id | calendar uri
     * @return array{project:array{id:int,name:string,url:string}, tabs:list<array{key:string,label:string,url:string}>}|null
     */
    public function lookup(string $uid, string $app, string $ref): ?array {
        if ($ref === '' || strlen($ref) > 1024) {
            return null;
        }
        $this->roomMemo = [];
        $list = $this->collectives->listForUser($uid);
        if (in_array($app, ['spreed', 'deck', 'calendar'], true)) {
            if ($app === 'deck' && !ctype_digit($ref)) {
                return null;
            }
            try {
                $list = $this->candidatesFor($app, $ref, $list);
            } catch (\Throwable) {
                // A target lookup failed: fall back to checking every collective, as before.
            }
        }
        foreach ($list as $c) {
            if ($this->matches($c, $app, $ref)) {
                return $this->describe($c);
            }
        }
        return null;
    }

    /**
     * Resolve the target object once and keep only the collectives that could own it. The
     * survivors are verified by matches() (the forward resolver), so the answer never depends on
     * this being exact, only on it being a superset (see candidates()). Seeds the resolver's group
     * cache for every collective, so the verification pass issues no group queries.
     *
     * @param list<array{id:int,name:string,slug:string,emoji:string}> $list
     * @return list<array{id:int,name:string,slug:string,emoji:string}>
     */
    private function candidatesFor(string $app, string $ref, array $list): array {
        if ($list === []) {
            return [];
        }
        $groupsById = $this->resolver->groupsForMany(array_map(static fn(array $c): int => $c['id'], $list));
        $pinKey = ['spreed' => 'talkToken', 'deck' => 'deckBoardId', 'calendar' => 'calendarUri'][$app];
        $overrides = $this->resolver->overridesFor(array_map(static fn(array $c): int => $c['id'], $list));
        $pins = [];
        foreach ($list as $c) {
            $pins[$c['id']] = $overrides[(int)$c['id']][$pinKey] ?? null;
        }
        $target = ['ref' => $ref, 'groups' => [], 'title' => null];
        if ($app === 'spreed') {
            $room = $this->resolver->talkTarget($ref);
            if ($room === null) {
                return []; // talkRoom() only ever returns an existing room, pinned or not
            }
            $target['groups'] = $room['groups'];
            $target['title'] = $room['name'];
        } elseif ($app === 'deck') {
            $board = $this->resolver->deckTarget((int)$ref);
            if ($board !== null) {
                $target['groups'] = $board['groups'];
                $target['title'] = $board['title'];
            }
        } else {
            $target['groups'] = $this->resolver->calendarShareGroups(self::calendarBases($ref));
        }
        return self::candidates($app, $list, $groupsById, $pins, $target);
    }

    /**
     * Pure. The collectives, in the given order, that could forward-resolve to the target: a
     * SUPERSET of the true matches. Proof, per forward resolver (ResourceResolver), with G(c) =
     * groupsFor(c) and "result" the object the resolver returns for c:
     *
     *  talkRoom: result is (1) the room pinned by override talkToken, found by token; or (2) a room
     *   with a 'groups' attendee in G(c) (the public-room filter and pick() only remove rows); or
     *   (3) pick(all rooms, 'name', [name - Chat], [name Chat], requireMatch) over every room.
     *   If result == target: (1) means pin == target token, (2) means target groups intersect G(c),
     *   (3) means pick([target], ...) is non-null (pick only returns rows scoring > 0, and a row's
     *   score does not depend on the other rows).
     *  deckBoardId: (1) override deckBoardId returned as is (even for a missing board), (2) an
     *   active board with a type-1 ACL participant in G(c), (3) pick(all active boards, 'title',
     *   [name], [name], requireMatch). Same three cases; the target is active in (2) and (3), so
     *   an inactive or missing board has no groups and no title here and only pins can match.
     *  calendarUri: (1) override calendarUri returned as is, (2) the uri of a calendar shared to a
     *   principal groups/<g>, g in G(c); it has NO title-only fallback and returns null when G(c)
     *   is empty. The target uri may be seen as <uri>_shared_by_<owner>, so a pin matches by
     *   matchesCalendarUri() and the target groups are those of every calendar stored under the
     *   ref or any prefix before a _shared_by_ marker, which contains the group of the picked one.
     *
     * adminGroupsOnly only tightens the ACL step (requireMatch), so it never adds a match.
     *
     * @param list<array{id:int,name:string}> $collectives
     * @param array<int, list<string>> $groupsById groupsFor() of each collective
     * @param array<int, mixed> $pins override pin of each collective for this app, or null
     * @param array{ref:string, groups:list<string>, title:?string} $target
     * @return list<array{id:int,name:string}>
     */
    public static function candidates(string $app, array $collectives, array $groupsById, array $pins, array $target): array {
        $out = [];
        foreach ($collectives as $c) {
            $id = (int)$c['id'];
            $pin = $pins[$id] ?? null;
            $pinned = match ($app) {
                'spreed' => $pin !== null && (string)$pin === $target['ref'],
                'deck' => $pin !== null && (int)$pin === (int)$target['ref'],
                'calendar' => $pin !== null && ResourceResolver::matchesCalendarUri($target['ref'], (string)$pin),
                default => false,
            };
            if ($pinned || array_intersect($groupsById[$id] ?? [], $target['groups']) !== []) {
                $out[] = $c;
                continue;
            }
            if ($target['title'] === null || $app === 'calendar') {
                continue;
            }
            $name = (string)$c['name'];
            $row = ['id' => 0, 'title' => $target['title']];
            $titled = $app === 'spreed'
                ? ResourceResolver::pick([$row], 'title', [$name . ' – Chat'], [$name . ' Chat'], 'id', true)
                : ResourceResolver::pick([$row], 'title', [$name], [$name], 'id', true);
            if ($titled !== null) {
                $out[] = $c;
            }
        }
        return $out;
    }

    /** Pure: the calendar uri itself and every prefix before a "_shared_by_" marker. @return list<string> */
    public static function calendarBases(string $ref): array {
        $bases = [$ref];
        $marker = '_shared_by_';
        $at = strpos($ref, $marker);
        while ($at !== false) {
            if ($at > 0) {
                $bases[] = substr($ref, 0, $at);
            }
            $at = strpos($ref, $marker, $at + 1);
        }
        return $bases;
    }

    /** @param array{id:int,name:string,slug:string,emoji:string} $c */
    private function matches(array $c, string $app, string $ref): bool {
        switch ($app) {
            case 'collectives':
                return ctype_digit($ref) && (int)$ref === $c['id'];
            case 'files':
                // First path segment is the group folder mount, named like the collective.
                $first = explode('/', ltrim($ref, '/'))[0] ?? '';
                return $first !== '' && $first === $c['name'] && $this->resolver->groupFolderId($c['name']) !== null;
            case 'spreed':
                $room = $this->talkRoomFor($c);
                return $room !== null && $room['token'] === $ref;
            case 'deck':
                return ctype_digit($ref) && $this->resolver->deckBoardId($c) === (int)$ref;
            case 'calendar':
                $uri = $this->resolver->calendarUri($c);
                return $uri !== null && ResourceResolver::matchesCalendarUri($ref, $uri);
            default:
                return false;
        }
    }

    /** @param array{id:int,name:string,slug:string,emoji:string} $c */
    private function describe(array $c): array {
        $base = $this->projectUrl($c['id']);
        $tabs = [];
        foreach (self::TABS as $key => $label) {
            $url = match ($key) {
                'home' => $base,
                'wiki' => $this->data->wikiUrl($c),
                'chat' => $this->chatUrl($c),
                default => $base . '/' . $key,
            };
            if ($url === null) {
                continue;
            }
            $tabs[] = ['key' => $key, 'label' => $label, 'url' => $url];
        }
        return [
            'project' => ['id' => $c['id'], 'name' => $c['name'], 'url' => $base],
            'tabs' => $tabs,
        ];
    }

    private function projectUrl(int $id): string {
        try {
            return $this->urlGenerator->linkToRoute('projecthub.project.show', ['id' => $id]);
        } catch (\Throwable) {
            return \OC::$WEBROOT . '/index.php/apps/projecthub/p/' . $id;
        }
    }

    /** talkRoom() memoised for the current lookup() only. */
    private function talkRoomFor(array $c): ?array {
        $id = (int)$c['id'];
        if (!array_key_exists($id, $this->roomMemo)) {
            $this->roomMemo[$id] = $this->resolver->talkRoom($c);
        }
        return $this->roomMemo[$id];
    }

    /** @param array{id:int,name:string} $c */
    private function chatUrl(array $c): ?string {
        $room = $this->talkRoomFor($c);
        if ($room === null || $room['token'] === '') {
            return null;
        }
        try {
            return $this->urlGenerator->linkToRoute('spreed.Page.showCall', ['token' => $room['token']]);
        } catch (\Throwable) {
            return \OC::$WEBROOT . '/index.php/call/' . $room['token'];
        }
    }
}

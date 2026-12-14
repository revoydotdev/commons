<?php
// Pure checks of DigestPolicy and InternalHmac (no Nextcloud). Prints JSON.
// Driven by tests/digest.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require __DIR__ . '/../../lib/Service/InternalHmac.php';
require __DIR__ . '/../../lib/Service/DigestPolicy.php';

use OCA\ProjectHub\Service\DigestPolicy as P;
use OCA\ProjectHub\Service\InternalHmac as H;

$secret = str_repeat('k', 32);
$now = 1_800_000_000;
$ts = (string)$now;
$body = '{"uid":"ana","from":1,"to":2}';
$sig = H::sign($secret, $ts, $body);

$hmac = [
    'ok' => H::verify($secret, $ts, $sig, $body, $now),
    'okUpper' => H::verify($secret, $ts, strtoupper($sig), $body, $now),
    'okEdgeSkew' => H::verify($secret, $ts, $sig, $body, $now + 120),
    'staleSkew' => H::verify($secret, $ts, $sig, $body, $now + 121),
    'futureSkew' => H::verify($secret, $ts, $sig, $body, $now - 121),
    'tamperedBody' => H::verify($secret, $ts, $sig, $body . ' ', $now),
    'otherTimestamp' => H::verify($secret, (string)($now + 1), $sig, $body, $now),
    'wrongSecret' => H::verify(str_repeat('j', 32), $ts, $sig, $body, $now),
    'shortSecret' => H::verify(str_repeat('k', 31), $ts, H::sign(str_repeat('k', 31), $ts, $body), $body, $now),
    'emptySecret' => H::verify('', $ts, H::sign('', $ts, $body), $body, $now),
    'badTimestamp' => H::verify($secret, '1.5e9', $sig, $body, $now),
    'emptySignature' => H::verify($secret, $ts, '', $body, $now),
    'truncatedSignature' => H::verify($secret, $ts, substr($sig, 0, 63), $body, $now),
    'emptyBodyGet' => H::verify($secret, $ts, H::sign($secret, $ts, ''), '', $now),
    'vector' => H::sign('0123456789abcdef0123456789abcdef', '1700000000', '{"a":1}'),
    'vectorExpected' => hash_hmac('sha256', '1700000000.{"a":1}', '0123456789abcdef0123456789abcdef'),
    'replayKeyHidesSig' => !str_contains(H::replayKey($sig), $sig) && H::replayKey($sig) === H::replayKey(strtoupper($sig)),
    'replayTtlOutlivesSkew' => H::REPLAY_TTL > 2 * H::SKEW,
    'loopback' => array_map([H::class, 'isLoopback'], [
        '127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '203.0.113.10', '203.0.113.11', '', 'localhost', '::ffff:203.0.113.11', '1127.0.0.1', '2001:db8::1',
    ]),
];

$levels = ['digest', 'immediate', 'mentions', 'off', 'weird'];
$kinds = P::KIND_ORDER;
$keep = [];
foreach ($levels as $level) {
    foreach ($kinds as $kind) {
        foreach ([false, true] as $personal) {
            if (P::keep($level, $kind, $personal)) {
                $keep[$level][] = $kind . ($personal ? '+p' : '');
            }
        }
    }
    $keep[$level] ??= [];
}

$day = 86400;
$to = $now;
$window = [
    'normal' => P::window($to - $day, $to, $now),
    'capped' => P::window($to - 5 * $day, $to, $now),
    'since' => P::window($to - $day, $to, $now, $to - 3600),
    'sinceAfterTo' => P::window($to - $day, $to, $now, $to + 10),
    'inverted' => P::window($to, $to - 1, $now),
    'equal' => P::window($to, $to, $now),
    'negative' => P::window(-5, $to, $now),
    'future' => P::window($to, $now + 301, $now),
    'slack' => P::window($to - $day, $now + 300, $now),
];
$w = ['from' => 100, 'to' => 200];

$ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:abc\r\n"
    . "DTSTART;TZID=America/New_York:20261203T180000\r\nSUMMARY:December meeting\r\n"
    . "ORGANIZER;CN=\"Will: Chair\":mailto:Will@Example.org\r\n"
    . "ATTENDEE;CN=Ana;PARTSTAT=NEEDS-ACTION:mailto:ana@exa\r\n mple.org\r\n"
    . "ATTENDEE;CUTYPE=GROUP:urn:uuid:group\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:abc\r\nRECURRENCE-ID:20261210T180000\r\n"
    . "DTSTART:20261210T230000Z\r\nATTENDEE:mailto:late@example.org\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
$icsUtc = "BEGIN:VEVENT\nDTSTART:20261203T230000Z\nEND:VEVENT\n";
$icsDate = "BEGIN:VEVENT\nDTSTART;VALUE=DATE:20261224\nEND:VEVENT\n";
$icsBadTz = "BEGIN:VEVENT\nDTSTART;TZID=Mars/Olympus:20261203T180000\nEND:VEVENT\n";

$projects = [
    ['id' => 5, 'name' => 'website', 'category' => 'operations'],
    ['id' => 1, 'name' => 'Board of Directors', 'category' => 'operations'],
    ['id' => 9, 'name' => 'Africa Hub', 'category' => 'hubs'],
    ['id' => 7, 'name' => 'Zeta', 'category' => 'unknown-cat'],
    ['id' => 3, 'name' => 'Budget', 'category' => 'operations'],
];

$items = [
    ['key' => 'card_due:1:1', 'kind' => 'card_due', 'projectId' => 1, 'ts' => 50],
    ['key' => 'board_comment:2', 'kind' => 'board_comment', 'projectId' => 1, 'ts' => 60],
    ['key' => 'board_post:3', 'kind' => 'board_post', 'projectId' => 1, 'ts' => 10],
    ['key' => 'board_post:4', 'kind' => 'board_post', 'projectId' => 1, 'ts' => 20],
    ['key' => 'board_post:5', 'kind' => 'board_post', 'projectId' => 9, 'ts' => 99],
    ['key' => 'board_post:6', 'kind' => 'board_post', 'projectId' => 42, 'ts' => 99],
];

$dedupe = P::dedupe([
    ['key' => 'card_mention:10', 'kind' => 'card_mention', 'cardId' => 7, 'actor' => ['uid' => 'bo']],
    ['key' => 'card_comment:11', 'kind' => 'card_comment', 'cardId' => 7, 'actor' => ['uid' => 'bo']],
    ['key' => 'card_comment:12', 'kind' => 'card_comment', 'cardId' => 7, 'actor' => ['uid' => 'cy']],
    ['key' => 'card_comment:13', 'kind' => 'card_comment', 'cardId' => 8, 'actor' => ['uid' => 'bo']],
    ['key' => 'board_post:1', 'kind' => 'board_post'],
    ['key' => 'board_post:1', 'kind' => 'board_post'],
]);

[$capped, $cut] = P::cap(range(1, 305));

echo json_encode([
    'hmac' => $hmac,
    'keep' => $keep,
    'contributes' => array_map([P::class, 'contributes'], $levels),
    'eligible' => [
        'oneDigest' => P::eligible(false, ['off', 'digest']),
        'immediateOnly' => P::eligible(false, ['immediate']),
        'mentionsOnly' => P::eligible(false, ['mentions']),
        'allOff' => P::eligible(false, ['off', 'off']),
        'none' => P::eligible(false, []),
        'globalOff' => P::eligible(true, ['digest']),
        'unknown' => P::eligible(false, ['weird']),
    ],
    'window' => $window,
    'inWindow' => [P::inWindow(99, $w), P::inWindow(100, $w), P::inWindow(199, $w), P::inWindow(200, $w)],
    'fresh' => [
        'aboveBoth' => P::notificationFresh(11, 10, 5),
        'equalLastSend' => P::notificationFresh(10, 10, 5),
        'belowCursor' => P::notificationFresh(11, 3, 11),
        'noCursors' => P::notificationFresh(1, 0, 0),
    ],
    'notificationKind' => [
        P::notificationKind('spreed', 'mention'), P::notificationKind('spreed', 'reply'),
        P::notificationKind('spreed', 'invitation'), P::notificationKind('spreed', 'call'), P::notificationKind('spreed', 'chat'),
        P::notificationKind('deck', 'card-assigned'), P::notificationKind('deck', 'card-comment-mentioned'),
        P::notificationKind('deck', 'board-shared'), P::notificationKind('deck', 'card-overdue'),
        P::notificationKind('twofactor_totp', 'mention'), P::notificationKind('projecthub', 'board_comment'),
    ],
    'deckActor' => [P::deckActor(['Card', 'Board', 'bo']), P::deckActor(['Card', 'Board']), P::deckActor(['Card', 'Board', 7]), P::deckActor(['Card', 'Board', ''])],
    'talkCommentId' => [P::talkCommentId('{"commentId":"42"}'), P::talkCommentId('{"commentId":0}'), P::talkCommentId('[]'), P::talkCommentId('garbage')],
    'human' => array_map([P::class, 'isHumanChatActor'], ['users', 'guests', 'emails', 'federated_users', 'bots', 'bridged', 'system', '']),
    'commentPersonal' => [
        'ownPost' => P::commentPersonal('ana', 'ana', []),
        'commentedBefore' => P::commentPersonal('ana', 'bo', ['ana']),
        'bystander' => P::commentPersonal('ana', 'bo', ['cy']),
    ],
    'calendarChange' => array_map([P::class, 'calendarChange'], ['object_add_event', 'object_update_event', 'object_delete_event', 'object_move_to_trash_event', 'object_add_event_self', 'object_add_todo', 'calendar_add']),
    'calendarParams' => [
        P::calendarParams('{"actor":"bo","calendar":{"id":3},"object":{"id":"abc-1","name":"Meeting","classified":false}}'),
        P::calendarParams('{"actor":"bo","object":{"id":"abc-2","name":"Busy","classified":true}}'),
        P::calendarParams('not json'),
    ],
    'ics' => [
        'tz' => P::parseIcs($ics),
        'utc' => P::parseIcs($icsUtc),
        'date' => P::parseIcs($icsDate),
        'badTz' => P::parseIcs($icsBadTz),
        'empty' => P::parseIcs(''),
    ],
    'isAttendee' => [
        P::isAttendee(P::parseIcs($ics)['attendees'], ' ANA@example.org '),
        P::isAttendee(P::parseIcs($ics)['attendees'], 'will@example.org'),
        P::isAttendee(P::parseIcs($ics)['attendees'], 'late@example.org'),
        P::isAttendee(P::parseIcs($ics)['attendees'], ''),
    ],
    'snippet' => [
        'short' => P::snippet("  Hello\n\tworld  "),
        'control' => P::snippet("a\x00b\x07c"),
        'long' => P::snippet(str_repeat('word ', 60)),
        'multibyte' => P::snippet(str_repeat('é', 200)),
        'exact' => P::snippet(str_repeat('x', 160)),
        'noSpace' => P::snippet('a ' . str_repeat('y', 300)),
    ],
    'digestHour' => array_map([P::class, 'digestHour'], ['', '7', '5', '22', '4', '23', 'x', '08', '-1']),
    'ignoreUids' => [P::ignoreUids(''), P::ignoreUids(' bot , cms-svc,,calendar-feed ')],
    'order' => array_column(P::orderProjects($projects, ['hubs', 'operations'], [3]), 'id'),
    'orderNoLead' => array_column(P::orderProjects($projects, ['operations', 'hubs'], []), 'id'),
    'sortItems' => array_column(P::sortItems($items, [9, 1]), 'key'),
    'dedupe' => array_column($dedupe, 'key'),
    'cap' => ['kept' => count($capped), 'cut' => $cut, 'last' => end($capped)],
], JSON_UNESCAPED_UNICODE);

<?php
// Pure checks of BoardRecipientPolicy (no Nextcloud). Prints JSON.
// Driven by tests/board-recipients.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/EmailLevelProvider.php';
require __DIR__ . '/../../lib/Service/BoardPolicy.php';
require __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';
require __DIR__ . '/../../lib/Service/BoardRecipientPolicy.php';

use OCA\ProjectHub\Service\BoardRecipientPolicy as P;

function cand(array $over = []): array {
    return $over + [
        'uid' => 'bea', 'enabled' => true, 'email' => 'bea@example.org', 'member' => true,
        'level' => 'digest', 'globalOff' => false, 'personalNow' => true, 'personal' => false, 'picked' => false,
    ];
}

function ev(array $over = []): array {
    return $over + ['kind' => P::KIND_POST, 'author' => 'ana', 'archived' => false, 'everyone' => false];
}

$d = static fn(array $c, array $e = []): string => (($r = P::decide(cand($c), ev($e)))['send'] ? 'send:' : 'skip:') . $r['reason'];

$out = [
    'keys' => [
        P::parseEventKey('board_post:12'),
        P::parseEventKey('board_comment:34'),
        P::parseEventKey('board_post:0'),
        P::parseEventKey('board_post:012'),
        P::parseEventKey('talk:1'),
        P::parseEventKey('board_post:1 '),
        P::parseEventKey(12),
        P::parseEventKey(null),
        P::eventKey(P::KIND_COMMENT, 9),
    ],
    'cursor' => [P::cursor(null), P::cursor(0), P::cursor(41), P::cursor(-1), P::cursor('4'), P::cursor(1.5)],
    'limit' => [P::feedLimit(null), P::feedLimit(1), P::feedLimit(500), P::feedLimit(0), P::feedLimit(501), P::feedLimit('20')],
    'member' => [
        // inPostGroup, globalAdmin, circleMember, private
        P::isMember(true, false, true, false),
        P::isMember(false, true, true, false),
        P::isMember(false, true, true, true),
        P::isMember(true, true, true, true),
        P::isMember(true, false, false, false),
        P::isMember(false, false, true, false),
    ],
    'personal' => [
        P::personal('ana', 'ana', []),
        P::personal('bea', 'ana', ['bea']),
        P::personal('cyd', 'ana', ['bea']),
        P::personal('', '', []),
    ],
    'decide' => [
        'immediatePost' => $d(['level' => 'immediate']),
        'immediateComment' => $d(['level' => 'immediate'], ['kind' => P::KIND_COMMENT]),
        'digestPost' => $d([]),
        'author' => $d(['uid' => 'ana', 'level' => 'immediate']),
        'archived' => $d(['level' => 'immediate'], ['archived' => true]),
        'notMember' => $d(['level' => 'immediate', 'member' => false]),
        'notMemberPicked' => $d(['member' => false, 'picked' => true]),
        'disabled' => $d(['level' => 'immediate', 'enabled' => false]),
        'noEmail' => $d(['level' => 'immediate', 'email' => ' ']),
        'globalOff' => $d(['level' => 'immediate', 'globalOff' => true]),
        'globalOffPicked' => $d(['picked' => true, 'globalOff' => true]),
        'levelOffPicked' => $d(['level' => 'off', 'picked' => true]),
        'levelOffEveryone' => $d(['level' => 'off'], ['everyone' => true]),
        'pickedPost' => $d(['picked' => true]),
        'pickedComment' => $d(['picked' => true], ['kind' => P::KIND_COMMENT]),
        'everyonePost' => $d([], ['everyone' => true]),
        'everyoneComment' => $d([], ['kind' => P::KIND_COMMENT, 'everyone' => true]),
        'personalNow' => $d(['personal' => true], ['kind' => P::KIND_COMMENT]),
        'personalHeld' => $d(['personal' => true, 'personalNow' => false], ['kind' => P::KIND_COMMENT]),
        'personalMentions' => $d(['personal' => true, 'personalNow' => false, 'level' => 'mentions'], ['kind' => P::KIND_COMMENT]),
        'mentionsNotPersonal' => $d(['level' => 'mentions'], ['kind' => P::KIND_COMMENT]),
        'personalOnPostKind' => $d(['personal' => true]),
    ],
    'primary' => [
        P::primaryProject([['id' => 9, 'archived' => false], ['id' => 4, 'archived' => false]]),
        P::primaryProject([['id' => 4, 'archived' => true], ['id' => 9, 'archived' => false]]),
        P::primaryProject([['id' => 4, 'archived' => true]]),
        P::primaryProject([]),
    ],
    'everyoneTiers' => array_map([P::class, 'canNotifyEveryone'], ['admin', 'chair', 'active', 'observer', '']),
    'picks' => [
        'ok' => P::picks(['cyd', 'bea', 'bea', 'ana', '*', 7], false, ['ana', 'bea', 'cyd'], 'ana', 'active'),
        'nonMember' => P::picks(['zed'], false, ['ana', 'bea'], 'ana', 'admin'),
        'everyoneActive' => P::picks([], true, ['ana', 'bea'], 'ana', 'active'),
        'everyoneChair' => P::picks(['bea'], true, ['ana', 'bea'], 'ana', 'chair'),
        'tooMany' => P::picks(array_fill(0, 201, 'bea'), false, ['bea'], 'ana', 'admin'),
    ],
    'replyMode' => array_map([P::class, 'replyMode'], ['', 'off', 'pilot', ' ON ', 'yes']),
    'pilotUids' => [P::pilotUids('["admin1","admin2","admin1",3,""]'), P::pilotUids('nope'), P::pilotUids('{"a":"b"}')],
    'replyEnabled' => [
        P::replyEnabledFor('off', ['ana'], 'ana'),
        P::replyEnabledFor('pilot', ['ana'], 'ana'),
        P::replyEnabledFor('pilot', ['ana'], 'bea'),
        P::replyEnabledFor('on', [], 'bea'),
    ],
    'mayReply' => [
        'observer' => P::mayReply(['proj-board'], ['proj-board'], false),
        'active' => P::mayReply(['proj-board'], ['proj-board', 'tier-active-board'], false),
        'chair' => P::mayReply(['proj-board'], ['proj-board', 'tier-active-board', 'chair-board'], false),
        'superadmin' => P::mayReply(['proj-board'], ['legacy-superadmin'], false),
        'instanceAdmin' => P::mayReply(['proj-board'], [], true),
        'activeElsewhere' => P::mayReply(['proj-board'], ['proj-board', 'tier-active-web'], false),
    ],
    'onlyPicked' => [
        'picked' => $d(['picked' => true, 'level' => 'off'], ['onlyPicked' => true]),
        'immediateNotPicked' => $d(['level' => 'immediate'], ['onlyPicked' => true]),
        'pickedGlobalOff' => $d(['picked' => true, 'globalOff' => true], ['onlyPicked' => true]),
        'comment' => $d(['level' => 'immediate'], ['kind' => P::KIND_COMMENT, 'onlyPicked' => true]),
    ],
    'audience' => [
        'active' => P::audienceRows('active', ['zed'], ['ana', 'bea', 'cyd', 'zed'], ['cyd', 'ana', 'bea', 'out', 'bea'], 'ana'),
        'specific' => P::audienceRows('specific', ['cyd', 'bea', 'cyd'], ['ana', 'bea', 'cyd'], ['bea'], 'ana'),
        'specificNone' => P::audienceRows('specific', [], ['ana', 'bea'], ['bea'], 'ana'),
        'specificStranger' => P::audienceRows('specific', ['zzz'], ['ana', 'bea'], [], 'ana'),
        'bad' => P::audienceRows('everyone', [], ['ana'], [], 'ana'),
    ],
    'drafts' => [
        'key' => \OCA\ProjectHub\Service\BoardPolicy::draftKey(16),
        'empty' => \OCA\ProjectHub\Service\BoardPolicy::normalizeDraft(['subject' => '  ', 'message' => ''], 5),
        'notArray' => \OCA\ProjectHub\Service\BoardPolicy::normalizeDraft('x', 5),
        'kept' => \OCA\ProjectHub\Service\BoardPolicy::normalizeDraft(['subject' => 'Hi', 'message' => 'm', 'audience' => 'weird', 'picked' => ['bea', 'bea', 'bad uid!', 3]], 5),
        'specific' => \OCA\ProjectHub\Service\BoardPolicy::normalizeDraft(['message' => 'only body', 'audience' => 'specific', 'ts' => 9], 5),
        'longSubject' => mb_strlen(\OCA\ProjectHub\Service\BoardPolicy::normalizeDraft(['subject' => str_repeat('a', 600)], 5)['subject']),
    ],
];

echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";

<?php
// Pure checks of EventInvitePolicy (no Nextcloud). Prints JSON.
// Driven by tests/event-invite.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require __DIR__ . '/../../lib/Service/EventNoticeException.php';
require __DIR__ . '/../../lib/Service/EventInvitePolicy.php';
require __DIR__ . '/../../lib/Service/ExactContactPolicy.php';

use OCA\ProjectHub\Service\EventInvitePolicy as P;
use OCA\ProjectHub\Service\EventNoticeException;
use OCA\ProjectHub\Service\ExactContactPolicy as X;

$uids = static function (mixed $in): array|string {
    try {
        return P::requestedUids($in);
    } catch (EventNoticeException $e) {
        return $e->getCode() . ':' . $e->getMessage();
    }
};

$emails = static function (mixed $in, int $uidCount = 0): array|string {
    try {
        return P::requestedEmails($in, $uidCount);
    } catch (EventNoticeException $e) {
        return $e->getCode() . ':' . $e->getMessage();
    }
};

$fifty = array_map(static fn (int $i) => 'u' . $i, range(1, 50));
$fiftyOne = [...$fifty, 'u51'];

$row = static fn (string $uid, ?string $email) => ['uid' => $uid, 'displayName' => ucfirst($uid), 'email' => $email];

echo json_encode([
    'uids' => [
        'plain' => $uids(['ana', 'bea']),
        'dedupe' => $uids(['Ana', 'ana', 'bea', 'ANA']),
        'empty' => $uids([]),
        'notList' => $uids(['a' => 'ana']),
        'notArray' => $uids('ana'),
        'nonString' => $uids(['ana', 7]),
        'blank' => $uids(['']),
        'badChars' => $uids(["ana\r\nBcc: x"]),
        'tooLong' => $uids([str_repeat('a', 65)]),
        'fifty' => count($uids($fifty)),
        'fiftyOne' => $uids($fiftyOne),
        'fiftyOneDupes' => count($uids([...$fifty, 'U1'])),
    ],
    'emails' => [
        'plain' => $emails([' Ana@Example.org ', 'ana@example.org', 'bea@example.org']),
        'partial' => $emails(['ana@']),
        'name' => $emails(['Ana Rivera']),
        'notList' => $emails('ana@example.org'),
        'withUids' => $emails(['a@example.org', 'b@example.org'], 49),
        'isEmail' => [P::isEmail('ana@example.org'), P::isEmail(' ana@example.org '), P::isEmail('ana'), P::isEmail('ana@'), P::isEmail('@example.org'), P::isEmail('')],
    ],
    'contact' => [
        'terms' => [
            'email' => X::terms(' Alex@Example.org ', ['UID', 'FN', 'EMAIL']),
            'uid' => X::terms('admin2', ['UID', 'FN', 'EMAIL']),
            'emailNotSearched' => X::terms('alex@example.org', ['FN']),
            'uidNotSearched' => X::terms('admin2', ['FN', 'EMAIL']),
            'lowercaseProps' => X::terms('admin2', ['uid']),
            'empty' => X::terms('', ['UID', 'FN', 'EMAIL']),
            'spaces' => X::terms('   ', ['UID', 'EMAIL']),
            'wildcard' => X::terms('*', ['UID', 'FN', 'EMAIL']),
            'percent' => X::terms('wr%', ['UID', 'EMAIL']),
            'partialEmail' => X::terms('alex@', ['EMAIL']),
            'notString' => X::terms(null, ['UID', 'EMAIL']),
            'badProps' => X::terms('admin2', 'UID'),
        ],
        'sameAddress' => [
            X::sameAddress('Alex@Example.org', ' alex@example.org '),
            X::sameAddress('alex@example.org', 'alex@example.or'),
            X::sameAddress('alex@example.org', 'innie@example.org'),
            X::sameAddress('', ''),
            X::sameAddress(null, 'a@b.c'),
        ],
        'sameUid' => [X::sameUid('admin2', 'Admin2'), X::sameUid('admin2', 'admin'), X::sameUid('', '')],
        'row' => X::row('admin2', 'Alex Example', 'alex@example.org', 'https://cloud.example.org/avatar/admin2/64'),
        'rowNoPhoto' => X::row('admin2', '', 'alex@example.org', '/avatar/admin2/64'),
        'limit' => [X::limit([]), X::limit(['limit' => 1]), X::limit(['limit' => 100]), X::limit(['limit' => 0]), X::limit(['limit' => '5']), X::limit(null)],
    ],
    'may' => [
        // anyone, enabled, isActor, inProjectGroup, offered
        'searcherAnyone' => P::mayInvite(true, true, false, false, false),
        'observerMember' => P::mayInvite(false, true, false, true, false),
        'observerOffered' => P::mayInvite(false, true, false, false, true),
        'observerOutsider' => P::mayInvite(false, true, false, false, false),
        'disabled' => P::mayInvite(true, false, false, true, true),
        'self' => P::mayInvite(true, true, true, true, true),
    ],
    'shape' => [
        'mixed' => P::shape(['ana', 'Bea', 'cyd', 'dee', 'eve'], [
            'ana' => $row('ana', 'ana@example.org'),
            'bea' => $row('bea', 'bea@example.org'),
            'dee' => $row('dee', null),
            'eve' => $row('eve', 'bad "x"@example.org'),
            'zed' => $row('zed', 'zed@example.org'),
        ]),
    ],
]);

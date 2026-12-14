<?php
// Pure checks of reply-by-email tokens and the reply decision order (WP 3-A).
// No Nextcloud. Prints JSON; driven by tests/email-reply.test.mjs.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/EmailLevelProvider.php';
require __DIR__ . '/../../lib/Service/BoardPolicy.php';
require __DIR__ . '/../../lib/Service/WorkingGroupRolePolicy.php';
require __DIR__ . '/../../lib/Service/BoardRecipientPolicy.php';
require __DIR__ . '/../../lib/Service/ReplyTokenService.php';
require __DIR__ . '/../../lib/Service/EmailReplyPoster.php';

use OCA\ProjectHub\Service\EmailReplyPoster as R;
use OCA\ProjectHub\Service\ReplyTokenService as T;

$tokens = [];
for ($i = 0; $i < 200; $i++) {
    $tokens[] = T::generate();
}
$allValid = array_reduce($tokens, static fn(bool $ok, string $t): bool => $ok && T::validFormat($t), true);

$row = static fn(array $o = []): array => $o + ['expires_at' => 2000, 'use_count' => 0, 'max_uses' => 10, 'revoked_at' => null];

$ok = [
    'found' => true, 'duplicate' => false, 'state' => T::STATE_OK, 'objectType' => T::OBJECT_BOARD_POST,
    'senderMatches' => true, 'replyEnabled' => true, 'userEnabled' => true, 'project' => true, 'circle' => true,
    'mayReply' => true, 'commentsAllowed' => true, 'body' => null,
];
$o = static fn(array $over): ?string => R::outcomeFor(array_merge($ok, $over));

$long = str_repeat('a', 1001);

echo json_encode([
    'token' => [
        'allValid' => $allValid,
        'unique' => count(array_unique($tokens)) === count($tokens),
        'len' => strlen($tokens[0]),
        'zero' => T::base32(str_repeat("\0", 16)),
        'ones' => T::base32(str_repeat("\xFF", 16)),
        'formats' => array_map([T::class, 'validFormat'], [
            'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxy1',
            'abcdefghijklmnopqrstuvwxy', 'abcdefghijklmnopqrstuvwxyz2', 26, null,
        ]),
        'hash' => T::hash('abc'),
        'logRef' => T::logRef(T::hash('abc')),
    ],
    'canonical' => array_map([T::class, 'canonicalEmail'], [
        ' Test.User@Gmail.com ', 'test.user+board@googlemail.com', 'Test.User@example.org', 'nobody',
    ]),
    'state' => [
        T::state($row(), 1000),
        T::state($row(['expires_at' => 1000]), 1000),
        T::state($row(['use_count' => 10]), 1000),
        T::state($row(['revoked_at' => 5]), 1000),
        T::state($row(['revoked_at' => 5, 'expires_at' => 1]), 1000),
    ],
    'outcome' => [
        'ok' => $o([]),
        'notFound' => $o(['found' => false, 'duplicate' => true]),
        'duplicateBeforeExpiry' => $o(['duplicate' => true, 'state' => T::STATE_EXPIRED]),
        'expired' => $o(['state' => T::STATE_EXPIRED, 'senderMatches' => false]),
        'revoked' => $o(['state' => T::STATE_REVOKED]),
        'exhausted' => $o(['state' => T::STATE_EXHAUSTED]),
        'unsupported' => $o(['objectType' => 'talk_message']),
        'sender' => $o(['senderMatches' => false, 'replyEnabled' => false]),
        'disabled' => $o(['replyEnabled' => false, 'userEnabled' => false]),
        'userDisabled' => $o(['userEnabled' => false]),
        'archivedOrGone' => $o(['project' => false]),
        'removedMember' => $o(['circle' => false, 'mayReply' => false]),
        'observer' => $o(['mayReply' => false, 'commentsAllowed' => false]),
        'closed' => $o(['commentsAllowed' => false, 'body' => R::TOO_LONG]),
        'tooLong' => $o(['body' => R::TOO_LONG]),
        'empty' => $o(['body' => R::EMPTY_BODY]),
    ],
    'text' => [
        R::replyText("  Thanks @all, see you @HERE.\r\n "),
        R::replyText(" \n\t "),
        R::replyText($long)['error'],
        R::replyText(str_repeat('a', 1000))['error'],
        R::replyText(str_repeat('a', 984))['error'],
        R::replyText(str_repeat('a', 983))['error'],
        R::replyText('mail@example.org')['text'],
        R::replyText('ops@all.example')['text'],
    ],
    'suffix' => R::SUFFIX,
    'inbound' => array_map([R::class, 'validInboundHash'], [hash('sha256', 'x'), strtoupper(hash('sha256', 'x')), 'abc', null]),
    'constants' => ['ttl' => T::TTL, 'maxUses' => T::MAX_USES, 'purgeAfter' => T::PURGE_AFTER],
], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";

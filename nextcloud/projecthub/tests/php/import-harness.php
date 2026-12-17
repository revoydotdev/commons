<?php
declare(strict_types=1);
require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/BoardPolicy.php';
require __DIR__ . '/../../lib/Service/BoardImportPlanner.php';
use OCA\ProjectHub\Service\BoardImportPlanner as P;

$idx = P::buildEmailIndex([
    ['uid' => 'ann', 'email' => 'Pat.Example@Gmail.com'],
    ['uid' => 'bob', 'email' => 'bob@example.org'],
    ['uid' => 'dup1', 'email' => 'twin@example.org'],
    ['uid' => 'dup2', 'email' => 'TWIN@example.org'],
    ['uid' => 'nomail', 'email' => null],
]);
$names = P::buildNameIndex([
    ['uid' => 'ann', 'name' => 'Pat Example'], ['uid' => 'bob', 'name' => 'Bob Jones'],
    ['uid' => 't1', 'name' => 'Twin Person'], ['uid' => 't2', 'name' => 'twin  person'],
    ['uid' => 'roy', 'name' => 'Roy'], ['uid' => 'x', 'name' => null],
]);
$bundle = fn(array $over = []) => array_merge([
    'version' => 1, 'collectiveId' => 21,
    'messages' => [['bcId' => '1', 'subject' => 'S', 'markdown' => 'm', 'createdAt' => '2020-01-02T03:04:05.000Z', 'comments' => [['bcId' => '2', 'markdown' => 'c', 'createdAt' => '2020-01-03T00:00:00Z']]]],
], $over);

echo json_encode([
    'canon' => [P::canonicalEmail(' A.B+x@GoogleMail.com '), P::canonicalEmail('A.B@Example.org')],
    'index' => $idx,
    'matchDots' => P::attribute(['email' => 'patexample@gmail.com'], $idx, $names, [], 'cms-svc'),
    'matchPlus' => P::attribute(['email' => 'pat.example+bc@gmail.com'], $idx, $names, [], 'cms-svc'),
    'matchCase' => P::attribute(['email' => 'BOB@example.org'], $idx, $names, [], 'cms-svc'),
    'ambiguous' => P::attribute(['email' => 'twin@example.org'], $idx, $names, [], 'cms-svc'),
    'unknown' => P::attribute(['email' => 'who@example.org', 'name' => 'Who Else'], $idx, $names, [], 'cms-svc'),
    'noEmail' => P::attribute([], $idx, $names, [], 'cms-svc'),
    'masked' => P::attribute(['email' => "a\u{2022}\u{2022}@\u{2022}\u{2022}.com", 'name' => 'Nobody'], $idx, $names, [], 'cms-svc'),
    'byName' => P::attribute(['name' => 'Pat  EXAMPLE (she/her)', 'email' => "a\u{2022}@\u{2022}.com"], $idx, $names, [], 'cms-svc'),
    'nameAmbiguous' => P::attribute(['name' => 'Twin Person'], $idx, $names, [], 'cms-svc'),
    'singleName' => P::attribute(['name' => 'Roy'], $idx, $names, [], 'cms-svc'),
    'override' => P::attribute(['bcId' => '77', 'name' => 'Alex Example'], $idx, $names, ['77' => 'admin2'], 'cms-svc'),
    'names' => $names,
    'byline' => [P::withByline('hi', 'Jo *_Doe', true), P::withByline('hi', 'Jo', false)],
    'subject' => [P::subject("  a \n b "), P::subject(''), mb_strlen(P::subject(str_repeat('é', 600)))],
    'bodyCap' => mb_strlen(P::body(str_repeat('x', 30000))),
    'epoch' => [P::epoch('2020-01-02T03:04:05.000Z'), P::epoch('nope'), P::epoch(null)],
    'valid' => P::validateBundle($bundle()),
    'archive' => P::validateBundle($bundle(['collectiveId' => 51])),
    'badMsg' => P::validateBundle($bundle(['messages' => [['bcId' => '', 'subject' => 'x']]])),
    'dupMsg' => P::validateBundle($bundle(['messages' => [
        ['bcId' => '1', 'subject' => 'S', 'markdown' => 'm', 'createdAt' => '2020-01-02T00:00:00Z'],
        ['bcId' => '1', 'subject' => 'S', 'markdown' => 'm', 'createdAt' => '2020-01-02T00:00:00Z'],
    ]])),
    'badVersion' => P::validateBundle($bundle(['version' => 2])),
], JSON_UNESCAPED_UNICODE);

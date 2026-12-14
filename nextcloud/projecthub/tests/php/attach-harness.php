<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/Service/AttachFilesPolicy.php';
use OCA\ProjectHub\Service\AttachFilesPolicy as P;

$sha = str_repeat('a', 64);
$ok = ['bc_kind' => 'message', 'bc_id' => 12, 'groupfolder_id' => 3, 'source_path' => '_Legacy import (Apr 2026)/Files/Inline/a.pdf', 'filename' => 'a.pdf', 'sha256' => $sha];
$url = 'https://x.org/cloud/index.php/f/55';
$bc = 'https://3.basecamp.com/1/blobs/abc/download/a.pdf';

echo json_encode([
    'valid' => P::validateRow($ok),
    'badKind' => P::validateRow(['bc_kind' => 'x'] + $ok),
    'badSha' => P::validateRow(['sha256' => 'zz'] + $ok),
    'badName' => [P::validateRow(['filename' => 'a/b'] + $ok), P::validateRow(['filename' => '..'] + $ok)],
    'badPath' => [P::validateRow(['source_path' => '../etc/passwd'] + $ok), P::validateRow(['source_path' => '/'] + $ok)],
    'badId' => P::validateRow(['bc_id' => 'abc', 'groupfolder_id' => 0] + $ok),
    'notArray' => P::validateRow('x'),
    'cleanPath' => [P::cleanPath('/a//b/./c'), P::cleanPath('a/../b')],
    'clash' => [P::clashName('a.pdf', '9'), P::clashName('noext', '9'), P::clashName('.hidden', '9'), P::clashName('x.tar.gz', '9')],
    'destNew' => P::destination('a.pdf', '9', $sha, []),
    'destSame' => P::destination('a.pdf', '9', strtoupper($sha), ['a.pdf' => $sha]),
    'destClash' => P::destination('a.pdf', '9', $sha, ['a.pdf' => 'other']),
    'destClashSame' => P::destination('a.pdf', '9', $sha, ['a.pdf' => 'other', 'a (bc-9).pdf' => $sha]),
    'destConflict' => P::destination('a.pdf', '9', $sha, ['a.pdf' => 'o', 'a (bc-9).pdf' => 'o2']),
    'replace' => P::applyLink("see [a.pdf]($bc) ok [other]($bc)", 'a.pdf', $url),
    'replaceEscaped' => P::applyLink("[a\\[1\\].pdf]($bc)", 'a[1].pdf', $url),
    'noReplaceNonBasecamp' => P::applyLink('[a.pdf](https://example.org/a.pdf)', 'a.pdf', $url),
    'append' => P::applyLink("hello\n", 'a.pdf', $url),
    'appendSecond' => P::applyLink("hello\n\n\u{1F4CE} [a.pdf]($url)", 'b[1].pdf', 'https://x.org/cloud/index.php/f/56'),
    'appendEmpty' => P::applyLink('', 'a.pdf', $url),
    'already' => P::applyLink("x\n\n\u{1F4CE} [a.pdf]($url)", 'a.pdf', $url),
    'prefixId' => P::applyLink("[a.pdf]($url" . '5)', 'a.pdf', $url),
    'idem' => (function () use ($bc, $url) {
        $a = P::applyLink("[a.pdf]($bc)", 'a.pdf', $url);
        $b = P::applyLink($a['body'], 'a.pdf', $url);
        $c = P::applyLink('hi', 'a.pdf', $url);
        $d = P::applyLink($c['body'], 'a.pdf', $url);
        return [$a['outcome'], $b['outcome'], $b['body'] === $a['body'], $c['outcome'], $d['outcome'], $d['body'] === $c['body']];
    })(),
    'cleanName' => [P::cleanName('.env'), P::cleanName('..hidden.pdf'), P::cleanName('. spaced'), P::cleanName('plain.pdf'), P::cleanName('...')],
    'fits' => [P::fits(str_repeat('a', 20000)), P::fits(str_repeat('a', 20001))],
    'summary' => P::summarize([['outcome' => 'linked', 'copied' => true], ['outcome' => 'already'], ['outcome' => 'unmatched'], ['outcome' => 'error'], ['outcome' => 'replaced', 'copied' => true]]),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/Service/RelinkPolicy.php';
use OCA\ProjectHub\Service\RelinkPolicy as P;

$a = 'https://3.basecamp.com/1/buckets/2/messages/3';
$b = 'https://3.basecamp.com/1/join/XYZ';
$c = 'https://storage.3.basecamp.com/1/blobs/u/download/a%20b.png';
$n = 'https://x.org/cloud/apps/projecthub/p/5/board/9';
$f = 'https://x.org/cloud/index.php/f/7';
$map = [$a => ['action' => 'replace', 'replacement' => $n], $b => ['action' => 'unlink'], $c => ['action' => 'replace', 'replacement' => $f]];

echo json_encode([
    'link' => P::rewrite("see [the post]($a) now", $map),
    'selfLabel' => P::rewrite("[$a]($a)", $map),
    'unlinkLabel' => P::rewrite("[Join us]($b)!", $map),
    'unlinkSelf' => P::rewrite("x [$b]($b) y", $map),
    'image' => P::rewrite("![a b.png]($c)", $map),
    'auto' => P::rewrite("<$a> and <$b>", $map),
    'bare' => P::rewrite("go $a or $b.", $map),
    'prefixSafe' => P::rewrite("[x]({$a}4)", $map),
    'unknown' => P::rewrite('[y](https://3.basecamp.com/1/buckets/2/todos/8)', $map),
    'keep' => P::rewrite("[z]($a)", [$a => ['action' => 'keep']]),
    'escapedLabel' => P::rewrite("[a\\]b]($a)", $map),
    'paren' => P::rewrite('[Logo (1).png](https://storage.app.basecamp.com/1/blobs/x/download/Logo%20(1).png)[L2](https://storage.app.basecamp.com/1/blobs/y/download/b.png)', [
        'https://storage.app.basecamp.com/1/blobs/x/download/Logo%20(1).png' => ['action' => 'replace', 'replacement' => 'https://x.org/f/1'],
        'https://storage.app.basecamp.com/1/blobs/y/download/b.png' => ['action' => 'replace', 'replacement' => 'https://x.org/f/2'],
    ]),
    'labelUrl' => P::rewrite("[$b]($a)", $map),
    'labelUrlKeep' => P::rewrite("[$a](https://3.basecamp.com/1/buckets/2/todos/8)", $map),
    'idem' => (function () use ($a, $b, $map) { $x = P::rewrite("[p]($a) [j]($b) $a", $map); $y = P::rewrite($x['body'], $map); return [$x['body'] === $y['body'], $y['replaced'], $y['unlinked']]; })(),
    'validOk' => P::validateMap($map),
    'validBad' => P::validateMap([
        'https://example.org/x' => ['action' => 'unlink'],
        $a => ['action' => 'replace', 'replacement' => 'https://3.basecamp.com/1/x'],
        $b => ['action' => 'delete'],
        $c => ['action' => 'replace', 'replacement' => 'https://x.org/a b'],
    ]),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

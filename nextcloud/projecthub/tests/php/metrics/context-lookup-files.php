<?php
// php.context.lookupFiles: ContextService::lookup for a file under the group folder of the 40th of 50 collectives.
declare(strict_types=1);

require_once __DIR__ . '/../metrics-harness/context-setup.php';

$r = \Harness\contextService()->lookup('alice', 'files', '/Group 40/Notes/Welcome.md');
if ($r === null || $r['project']['id'] !== 40) {
    fwrite(STDERR, "lookupFiles did not resolve collective 40\n");
    exit(1);
}
echo 'METRIC php.context.lookupFiles ' . \Harness\calls() . "\n";

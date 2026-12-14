<?php
// php.context.lookupTalk: ContextService::lookup for a Talk token owned by the 40th of a user's 50
// collectives. Prints every round trip (DB, IConfig, collectives service) as one METRIC line.
declare(strict_types=1);

require_once __DIR__ . '/../metrics-harness/context-setup.php';

$r = \Harness\contextService()->lookup('alice', 'spreed', 'tok40');
if ($r === null || $r['project']['id'] !== 40) {
    fwrite(STDERR, "lookupTalk did not resolve collective 40\n");
    exit(1);
}
echo 'METRIC php.context.lookupTalk ' . \Harness\calls() . "\n";

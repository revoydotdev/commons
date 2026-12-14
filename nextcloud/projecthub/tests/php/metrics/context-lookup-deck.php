<?php
// php.context.lookupDeck: ContextService::lookup for a Deck board owned by the 40th of 50 collectives.
declare(strict_types=1);

require_once __DIR__ . '/../metrics-harness/context-setup.php';

$r = \Harness\contextService()->lookup('alice', 'deck', '40');
if ($r === null || $r['project']['id'] !== 40) {
    fwrite(STDERR, "lookupDeck did not resolve collective 40\n");
    exit(1);
}
echo 'METRIC php.context.lookupDeck ' . \Harness\calls() . "\n";

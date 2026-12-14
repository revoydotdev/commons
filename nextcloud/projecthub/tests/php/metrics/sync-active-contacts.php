<?php
// php.jobs.syncActiveContacts: one steady-state run of SyncActiveContacts (hourly) over 50 project
// groups. A warm-up run creates the books, cards and shares; the measured run must change nothing.
declare(strict_types=1);

require_once __DIR__ . '/../metrics-harness/jobs-setup.php';

$svc = \Harness\activeContactsService();
$svc->syncAll();
$GLOBALS['H'] = ['db' => 0, 'config' => 0, 'service' => 0];
$report = $svc->syncAll();

$statuses = array_count_values(array_column($report['groups'], 'status'));
if (($statuses['unchanged'] ?? 0) !== 50) {
    fwrite(STDERR, 'expected 50 unchanged groups, got ' . json_encode($statuses) . "\n");
    exit(1);
}
echo 'METRIC php.jobs.syncActiveContacts ' . \Harness\calls() . "\n";

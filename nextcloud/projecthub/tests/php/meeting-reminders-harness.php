<?php
// Drives ReminderSchedule and TalkMeeting's join link alone (no Nextcloud). Prints JSON for
// tests/meeting-reminders.test.mjs.
declare(strict_types=1);

require __DIR__ . '/../../lib/Mail/TalkMeeting.php';
require __DIR__ . '/../../lib/Meeting/ReminderSchedule.php';

use OCA\ProjectHub\Mail\TalkMeeting;
use OCA\ProjectHub\Meeting\ReminderSchedule;

$start = 1_800_000_000;
$week = $start - 7 * 86400;
$cases = [
    'scheduledLongBefore_at24h' => ReminderSchedule::dueFor($start, $start - 86400, $week),
    'scheduledLongBefore_at24hPlus29m' => ReminderSchedule::dueFor($start, $start - 86400 + 1740, $week),
    'scheduledLongBefore_at24hPlus31m' => ReminderSchedule::dueFor($start, $start - 86400 + 1860, $week),
    'scheduledLongBefore_at1h' => ReminderSchedule::dueFor($start, $start - 3600, $week),
    'scheduledLongBefore_at2h' => ReminderSchedule::dueFor($start, $start - 7200, $week),
    'scheduled3hBefore_at1h' => ReminderSchedule::dueFor($start, $start - 3600, $start - 3 * 3600),
    'scheduled3hBefore_any24h' => ReminderSchedule::dueFor($start, $start - 86400 + 60, $start - 3 * 3600),
    'scheduled30mBefore_at1hWindow' => ReminderSchedule::dueFor($start, $start - 1800, $start - 1800),
    'afterStart' => ReminderSchedule::dueFor($start, $start + 60, $week),
];
$out = [
    'due' => $cases,
    'scheduledDue' => [
        'fresh' => ReminderSchedule::scheduledDue($start - 86400 * 3, $start - 86400 * 3 - 60, $start),
        'stale' => ReminderSchedule::scheduledDue($start - 86400 * 3, $start - 86400 * 5, $start),
        'noNext' => ReminderSchedule::scheduledDue($start, $start - 60, null),
        'past' => ReminderSchedule::scheduledDue($start + 10, $start - 60, $start),
    ],
    'phrase' => [ReminderSchedule::phrase('24h'), ReminderSchedule::phrase('1h'), ReminderSchedule::phrase('scheduled')],
    'join' => [
        TalkMeeting::joinLink('https://example.org/cloud/call/room1234'),
        TalkMeeting::joinLink('https://example.org/cloud/index.php/call/abc123xyz/'),
        TalkMeeting::joinLink('https://example.org/cloud/apps/files/'),
        TalkMeeting::joinLink(null),
    ],
    'token' => [TalkMeeting::roomToken('https://x.org/cloud/call/gbs294tb'), TalkMeeting::roomToken('https://x.org/cloud/call/BAD!')],
];
echo json_encode($out, JSON_UNESCAPED_SLASHES), PHP_EOL;

<?php
// Runs the pure PHP calendar helpers over tests/fixtures/calendar-links.inputs.json and prints
// the results as JSON, to be compared with calendar-links.expected.json (made by the TypeScript
// builder). Driven by tests/calendar-links.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require __DIR__ . '/../../lib/Mail/CalendarLinks.php';
require __DIR__ . '/../../../spreed-project-chat/overlay/lib/Plinth/MeetingRecurrence.php';

use OCA\ProjectHub\Mail\CalendarLinks;
use OCA\Talk\Plinth\MeetingRecurrence;

$in = json_decode(file_get_contents(__DIR__ . '/../fixtures/calendar-links.inputs.json'), true, 512, JSON_THROW_ON_ERROR);
$now = new DateTimeImmutable($in['now']);
$utc = static fn(?string $s): ?DateTimeImmutable => $s === null ? null : new DateTimeImmutable($s);

$out = ['events' => [], 'rrules' => [], 'rruleThrows' => [], 'descriptions' => []];
foreach ($in['events'] as $name => $e) {
    $e['start'] = $utc($e['start']);
    $e['end'] = $utc($e['end'] ?? null);
    $out['events'][$name] = [
        'google' => CalendarLinks::google($e),
        'outlookLive' => CalendarLinks::outlook($e, 'live'),
        'office365' => CalendarLinks::outlook($e, 'office365'),
        'ics' => CalendarLinks::ics($e, $now),
    ];
}
foreach ($in['rrules'] as $r) {
    $interval = $r['interval'] ?? null;
    $until = isset($r['until']) ? (new DateTimeImmutable($r['until']))->getTimestamp() : null;
    try {
        // A non-integer interval never reaches the method: the ?int parameter rejects it first.
        $out['rrules'][] = is_float($interval) ? throw new InvalidArgumentException('interval') : MeetingRecurrence::rrule($r['recurrence'] ?? null, $interval, $r['unit'] ?? null, $until);
        $out['rruleThrows'][] = false;
    } catch (InvalidArgumentException $e) {
        $out['rrules'][] = null;
        $out['rruleThrows'][] = true;
    }
}
foreach ($in['descriptions'] as $d) {
    $out['descriptions'][] = CalendarLinks::describeRrule($d);
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

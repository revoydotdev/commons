<?php
// Run on a Nextcloud host as the web/nextcloud user (boots Nextcloud for its autoloader):
//   sudo -u nextcloud php-legacy tests/php/invite-change-filter.php /usr/share/webapps/nextcloud lib/Dav/InviteChangeFilter.php
declare(strict_types=1);

$nc = $argv[1] ?? '/usr/share/webapps/nextcloud';
require $nc . '/lib/base.php';
require $argv[2] ?? __DIR__ . '/../../lib/Dav/InviteChangeFilter.php';

use OCA\ProjectHub\Dav\InviteChangeFilter;
use Sabre\VObject\Reader;

function ev(array $attendees, array $o = []): string {
	$o += ['start' => '20261215T110000', 'end' => '20261215T140000', 'summary' => 'Podcast Working Group', 'location' => '', 'extra' => '', 'vevents' => ''];
	$lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", "BEGIN:VEVENT", "UID:test-uid-1",
		"DTSTAMP:20261209T000000Z", "SEQUENCE:1", "DTSTART;TZID=America/New_York:{$o['start']}",
		"DTEND;TZID=America/New_York:{$o['end']}", "SUMMARY:{$o['summary']}",
		"ORGANIZER;CN=Org:mailto:org@example.org"];
	if ($o['location'] !== '') $lines[] = "LOCATION:{$o['location']}";
	if ($o['extra'] !== '') $lines[] = $o['extra'];
	foreach ($attendees as $a) $lines[] = str_contains($a, ':mailto:') ? "ATTENDEE;$a" : "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:$a";
	$lines[] = "END:VEVENT";
	if ($o['vevents'] !== '') $lines[] = $o['vevents'];
	$lines[] = "END:VCALENDAR";
	return implode("\r\n", $lines) . "\r\n";
}
function skip(string $old, string $new): array {
	$r = (new InviteChangeFilter())->unchangedAttendees(Reader::read($old), Reader::read($new));
	$k = array_keys($r); sort($k); return $k;
}
$fail = 0;
function check(string $name, array $got, array $want): void {
	global $fail; sort($want);
	$ok = $got === $want; if (!$ok) $fail++;
	echo ($ok ? 'ok   ' : 'FAIL ') . $name . ($ok ? '' : '  got=' . json_encode($got) . ' want=' . json_encode($want)) . "\n";
}

$ab = ['a@x.org', 'b@x.org'];
check('adding a guest skips existing guests only', skip(ev($ab), ev([...$ab, 'c@x.org'])), ['mailto:a@x.org', 'mailto:b@x.org']);
check('no previous version: nobody skipped', (new InviteChangeFilter())->unchangedAttendees(null, Reader::read(ev($ab))) === [] ? [] : ['x'], []);
check('time change + new guest: nobody skipped', skip(ev($ab), ev([...$ab, 'c@x.org'], ['start' => '20261215T120000'])), []);
check('end time change: nobody skipped', skip(ev($ab), ev($ab, ['end' => '20261215T150000'])), []);
check('location change: nobody skipped', skip(ev($ab), ev($ab, ['location' => 'Room 2'])), []);
check('title change: nobody skipped', skip(ev($ab), ev($ab, ['summary' => 'Renamed'])), []);
check('description change: nobody skipped', skip(ev($ab), ev($ab, ['extra' => 'DESCRIPTION:new agenda'])), []);
check('cancelled: nobody skipped', skip(ev($ab), ev($ab, ['extra' => 'STATUS:CANCELLED'])), []);
check('recurrence added: nobody skipped', skip(ev($ab), ev($ab, ['extra' => 'RRULE:FREQ=WEEKLY;COUNT=4'])), []);
check('immaterial change (categories) skips everyone', skip(ev($ab), ev($ab, ['extra' => 'CATEGORIES:podcast'])), ['mailto:a@x.org', 'mailto:b@x.org']);
check('removing a guest: remaining guest skipped', skip(ev($ab), ev(['a@x.org'])), ['mailto:a@x.org']);
check('address case differs: still matched', skip(ev(['A@X.org']), ev(['a@x.org', 'c@x.org'])), ['mailto:a@x.org']);
check('SCHEDULE-FORCE-SEND=REQUEST is honoured', skip(ev($ab), ev(['SCHEDULE-FORCE-SEND=REQUEST:mailto:a@x.org', 'b@x.org'])), ['mailto:b@x.org']);
$exc = "BEGIN:VEVENT\r\nUID:test-uid-1\r\nDTSTAMP:20261209T000000Z\r\nRECURRENCE-ID;TZID=America/New_York:20261222T110000\r\nDTSTART;TZID=America/New_York:20261222T130000\r\nDTEND;TZID=America/New_York:20261222T150000\r\nSUMMARY:Podcast Working Group\r\nORGANIZER:mailto:org@example.org\r\nATTENDEE:mailto:a@x.org\r\nATTENDEE:mailto:b@x.org\r\nEND:VEVENT";
$rr = ['extra' => 'RRULE:FREQ=WEEKLY;COUNT=4'];
check('moving one occurrence: nobody skipped', skip(ev($ab, $rr), ev($ab, $rr + ['vevents' => $exc])), []);
check('recurring, guest added: existing skipped', skip(ev($ab, $rr), ev([...$ab, 'c@x.org'], $rr)), ['mailto:a@x.org', 'mailto:b@x.org']);

// SEQUENCE bump: without it IMipPlugin's EventComparisonService drops the update email.
function bumped(string $old, string $new): array {
	$o = Reader::read($old); $n = Reader::read($new);
	$changed = (new InviteChangeFilter())->bumpSequences($o, $n);
	$seq = [];
	foreach ($n->select('VEVENT') as $e) {
		$k = isset($e->{'RECURRENCE-ID'}) ? (string)$e->{'RECURRENCE-ID'}->getValue() : 'master';
		$seq[$k] = isset($e->SEQUENCE) ? (int)$e->SEQUENCE->getValue() : null;
	}
	$mod = (new \OCA\DAV\CalDAV\EventComparisonService())->findModified($n, $o);
	return [$changed, $seq, count($mod['new'])];
}
function checkEq(string $name, $got, $want): void {
	global $fail; $ok = $got === $want; if (!$ok) $fail++;
	echo ($ok ? 'ok   ' : 'FAIL ') . $name . ($ok ? '' : '  got=' . json_encode($got) . ' want=' . json_encode($want)) . "\n";
}
// The 2026-12-09 case: end time moved, SEQUENCE left at 1, no LAST-MODIFIED.
[$c, $s, $m] = bumped(ev($ab), ev($ab, ['end' => '20261215T120000']));
checkEq('end time moved, client kept SEQUENCE: bumped to 2', [$c, $s], [true, ['master' => 2]]);
checkEq('...and NC comparison now sees the change', $m > 0, true);
[$c, $s, $m] = bumped(ev($ab), ev($ab, ['end' => '20261215T120000']));
$stock = (new \OCA\DAV\CalDAV\EventComparisonService())->findModified(Reader::read(ev($ab, ['end' => '20261215T120000'])), Reader::read(ev($ab)));
checkEq('control: without the bump NC sees no change', count($stock['new']), 0);
[$c, $s] = bumped(ev($ab), ev([...$ab, 'c@x.org']));
checkEq('guest added only: no bump', [$c, $s], [false, ['master' => 1]]);
[$c, $s] = bumped(ev($ab), ev($ab, ['extra' => 'CATEGORIES:podcast']));
checkEq('immaterial change: no bump', [$c, $s], [false, ['master' => 1]]);
[$c, $s] = bumped(ev($ab), str_replace('SEQUENCE:1', 'SEQUENCE:5', ev($ab, ['location' => 'Room 2'])));
checkEq('client already raised SEQUENCE: left alone', [$c, $s], [false, ['master' => 5]]);
[$c, $s] = bumped(ev($ab), str_replace("SEQUENCE:1\r\n", '', ev($ab, ['location' => 'Room 2'])));
checkEq('client dropped SEQUENCE: restored above old', [$c, $s], [true, ['master' => 2]]);
[$c, $s] = bumped(ev($ab, $rr + ['vevents' => $exc]), ev($ab, $rr + ['vevents' => str_replace('T150000', 'T160000', $exc)]));
checkEq('only one occurrence moved: only that one bumped', [$c, $s], [true, ['master' => 1, '20261222T110000' => 1]]);
[$c] = bumped(ev($ab), ev($ab, ['start' => '20261215T110000', 'extra' => '']));
checkEq('identical save: no bump', $c, false);
echo $fail ? "$fail FAILED\n" : "all passed\n";
exit($fail ? 1 : 0);

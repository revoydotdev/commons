<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Mail;

/**
 * Add-to-calendar link builders for invitation emails: Google, Outlook (live and Microsoft 365)
 * and an .ics body. A PHP mirror of src/utils/calendarLinks.ts; both are checked against
 * tests/fixtures/calendar-links.expected.json, so change them together.
 *
 * Pure: no Nextcloud classes, so tests/php/calendar-links-harness.php can load it alone.
 *
 * An event is an array: title, start (DateTimeInterface), end (?DateTimeInterface), allDay (bool),
 * description, location, url, rrule (no "RRULE:" prefix), timezone (IANA), uid. All-day dates come
 * from the UTC fields of start/end and end is exclusive.
 */
final class CalendarLinks {
    private const HOUR = 3600;
    private const DAY = 86400;

    private static function utc(\DateTimeInterface $d): \DateTimeImmutable {
        return \DateTimeImmutable::createFromInterface($d)->setTimezone(new \DateTimeZone('UTC'));
    }

    public static function formatUtc(\DateTimeInterface $d): string {
        return self::utc($d)->format('Ymd\THis\Z');
    }

    public static function formatDateOnly(\DateTimeInterface $d): string {
        return self::utc($d)->format('Ymd');
    }

    private static function resolveEnd(array $e): \DateTimeImmutable {
        $start = self::utc($e['start']);
        $end = $e['end'] ?? null;
        if ($end !== null && $end->getTimestamp() > $start->getTimestamp()) {
            return self::utc($end);
        }
        return $start->modify('+' . (!empty($e['allDay']) ? self::DAY : self::HOUR) . ' seconds');
    }

    public static function descriptionWithLink(array $e): string {
        $description = trim((string)($e['description'] ?? ''));
        $url = (string)($e['url'] ?? '');
        if ($url === '' || str_contains($description, $url)) {
            return $description;
        }
        $join = 'Join: ' . $url;
        return $description !== '' ? $description . "\n\n" . $join : $join;
    }

    /** encodeURIComponent: rawurlencode leaves ~ alone but escapes ! ' ( ) * which JS keeps. */
    private static function enc(string $v): string {
        return strtr(rawurlencode($v), ['%21' => '!', '%27' => "'", '%28' => '(', '%29' => ')', '%2A' => '*']);
    }

    private static function query(array $pairs): string {
        $out = [];
        foreach ($pairs as [$k, $v]) {
            if ($v !== null && $v !== '') {
                $out[] = $k . '=' . self::enc((string)$v);
            }
        }
        return implode('&', $out);
    }

    public static function google(array $e): string {
        $end = self::resolveEnd($e);
        $dates = !empty($e['allDay'])
            ? self::formatDateOnly($e['start']) . '/' . self::formatDateOnly($end)
            : self::formatUtc($e['start']) . '/' . self::formatUtc($end);
        $rrule = (string)($e['rrule'] ?? '');
        return 'https://calendar.google.com/calendar/render?' . self::query([
            ['action', 'TEMPLATE'],
            ['text', $e['title']],
            ['dates', $dates],
            ['details', self::descriptionWithLink($e)],
            ['location', ($e['location'] ?? '') ?: ($e['url'] ?? '')],
            ['ctz', $e['timezone'] ?? null],
            ['recur', $rrule !== '' ? 'RRULE:' . $rrule : null],
        ]);
    }

    /** @param 'live'|'office365' $flavour */
    public static function outlook(array $e, string $flavour = 'live'): string {
        $end = self::resolveEnd($e);
        $allDay = !empty($e['allDay']);
        $host = $flavour === 'office365' ? 'outlook.office.com' : 'outlook.live.com';
        $iso = static fn(\DateTimeImmutable $d): string => $allDay ? $d->format('Y-m-d') : $d->format('Y-m-d\TH:i:s\Z');
        return 'https://' . $host . '/calendar/0/deeplink/compose?' . self::query([
            ['path', '/calendar/action/compose'],
            ['rru', 'addevent'],
            ['subject', $e['title']],
            ['startdt', $iso(self::utc($e['start']))],
            ['enddt', $iso($end)],
            ['allday', $allDay ? 'true' : null],
            ['body', self::descriptionWithLink($e)],
            ['location', ($e['location'] ?? '') ?: ($e['url'] ?? '')],
        ]);
    }

    private static function escapeText(string $v): string {
        return preg_replace('/\r\n|\r|\n/', '\\n', str_replace(['\\', ';', ','], ['\\\\', '\\;', '\\,'], $v));
    }

    /** Fold at 75 octets without splitting a UTF-8 character. */
    private static function fold(string $line): string {
        if (strlen($line) <= 75) {
            return $line;
        }
        $out = [];
        $current = '';
        foreach (preg_split('//u', $line, -1, PREG_SPLIT_NO_EMPTY) as $ch) {
            $limit = $out === [] ? 75 : 74;
            if (strlen($current) + strlen($ch) > $limit) {
                $out[] = $current;
                $current = '';
            }
            $current .= $ch;
        }
        $out[] = $current;
        return implode("\r\n ", $out);
    }

    private static function local(\DateTimeInterface $d, string $tz): string {
        return \DateTimeImmutable::createFromInterface($d)->setTimezone(new \DateTimeZone($tz))->format('Ymd\THis');
    }

    public static function ics(array $e, ?\DateTimeInterface $now = null): string {
        $now ??= new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
        $end = self::resolveEnd($e);
        $uid = (string)($e['uid'] ?? '');
        if ($uid === '') {
            $uid = self::formatUtc($e['start']) . '-' . substr(sha1($e['title'] . ($e['url'] ?? '')), 0, 12) . '@example.org';
        }
        $rrule = (string)($e['rrule'] ?? '');
        $tz = (string)($e['timezone'] ?? '');
        $lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Commons//Meeting invitation//EN',
            'CALSCALE:GREGORIAN',
            'METHOD:PUBLISH',
            'BEGIN:VEVENT',
            'UID:' . $uid,
            'DTSTAMP:' . self::formatUtc($now),
        ];
        if (!empty($e['allDay'])) {
            $lines[] = 'DTSTART;VALUE=DATE:' . self::formatDateOnly($e['start']);
            $lines[] = 'DTEND;VALUE=DATE:' . self::formatDateOnly($end);
        } elseif ($rrule !== '' && $tz !== '') {
            $lines[] = 'DTSTART;TZID=' . $tz . ':' . self::local($e['start'], $tz);
            $lines[] = 'DTEND;TZID=' . $tz . ':' . self::local($end, $tz);
        } else {
            $lines[] = 'DTSTART:' . self::formatUtc($e['start']);
            $lines[] = 'DTEND:' . self::formatUtc($end);
        }
        if ($rrule !== '') {
            $lines[] = 'RRULE:' . $rrule;
        }
        $lines[] = 'SUMMARY:' . self::escapeText($e['title']);
        $description = self::descriptionWithLink($e);
        if ($description !== '') {
            $lines[] = 'DESCRIPTION:' . self::escapeText($description);
        }
        $location = ($e['location'] ?? '') ?: ($e['url'] ?? '');
        if ($location !== '') {
            $lines[] = 'LOCATION:' . self::escapeText($location);
        }
        if (!empty($e['url'])) {
            $lines[] = 'URL:' . $e['url'];
        }
        $lines[] = 'END:VEVENT';
        $lines[] = 'END:VCALENDAR';
        return implode("\r\n", array_map([self::class, 'fold'], $lines)) . "\r\n";
    }

    /** "Daily", "Every 3 days", "Weekly until Dec 31, 2026"; null when there is no known rule. */
    public static function describeRrule(?string $rrule): ?string {
        if ($rrule === null || $rrule === '') {
            return null;
        }
        $parts = [];
        foreach (explode(';', $rrule) as $piece) {
            $kv = explode('=', $piece, 2);
            $parts[$kv[0]] = $kv[1] ?? '';
        }
        $words = [
            'DAILY' => ['Daily', 'days'],
            'WEEKLY' => ['Weekly', 'weeks'],
            'MONTHLY' => ['Monthly', 'months'],
        ][$parts['FREQ'] ?? ''] ?? null;
        if ($words === null) {
            return null;
        }
        $interval = isset($parts['INTERVAL']) ? (int)$parts['INTERVAL'] : 1;
        $text = $interval > 1 ? 'Every ' . $interval . ' ' . $words[1] : $words[0];
        if (!empty($parts['UNTIL']) && preg_match('/^(\d{4})(\d{2})(\d{2})/', $parts['UNTIL'], $m)) {
            $date = new \DateTimeImmutable(sprintf('%s-%s-%s 12:00:00', $m[1], $m[2], $m[3]), new \DateTimeZone('UTC'));
            $text .= ' until ' . $date->format('M j, Y');
        }
        return $text;
    }
}

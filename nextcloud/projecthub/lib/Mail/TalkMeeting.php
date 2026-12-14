<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Mail;

/**
 * Pure helpers for recognising a Talk meeting and describing its time. No Nextcloud classes, so
 * tests/php/talk-invite-harness.php can load it alone.
 */
final class TalkMeeting {
    /**
     * The Talk room URL when $candidate is a call link on $ownHost (".../call/<token>", with or
     * without index.php), else null. Talk's scheduleMeeting writes it as the event's LOCATION.
     */
    public static function joinUrl(?string $candidate, string $ownHost): ?string {
        $candidate = trim((string)$candidate);
        if ($candidate === '' || !preg_match('~^https?://~i', $candidate)) {
            return null;
        }
        $parts = parse_url($candidate);
        if (!is_array($parts) || strcasecmp((string)($parts['host'] ?? ''), $ownHost) !== 0) {
            return null;
        }
        if (!preg_match('~/call/[a-z0-9]{4,30}/?$~', (string)($parts['path'] ?? ''))) {
            return null;
        }
        return $candidate;
    }

    /** The room token of a Talk call URL (".../call/<token>"), else null. */
    public static function roomToken(?string $callUrl): ?string {
        $path = (string)parse_url(trim((string)$callUrl), PHP_URL_PATH);
        return preg_match('~/call/([a-z0-9]{4,30})/?$~', $path, $m) ? $m[1] : null;
    }

    /**
     * The link emails use instead of the bare call URL: ProjectHub's /join/<token>, on the same host
     * and webroot. A bare call link shows a logged-out member Talk's guest page (group chats are
     * public rooms); /join sends them through the portal login and back to the call instead.
     */
    public static function joinLink(?string $callUrl): ?string {
        $callUrl = trim((string)$callUrl);
        $token = self::roomToken($callUrl);
        if ($token === null) {
            return null;
        }
        $base = (string)preg_replace('~/(index\.php/)?call/' . $token . '/?$~', '', $callUrl);
        return $base . '/apps/projecthub/join/' . $token;
    }

    /** "Sat, Nov 14, 2026, 9:00 - 10:30 AM CST (America/Chicago)" in $zone. */
    public static function whenIn(\DateTimeInterface $start, \DateTimeInterface $end, string $zone, bool $allDay = false): string {
        $tz = new \DateTimeZone($zone);
        $s = \DateTimeImmutable::createFromInterface($start)->setTimezone($tz);
        $e = \DateTimeImmutable::createFromInterface($end)->setTimezone($tz);
        if ($allDay) {
            return $s->format('D, M j, Y');
        }
        $label = ' ' . $s->format('T') . (str_contains($zone, '/') ? ' (' . $zone . ')' : '');
        if ($s->format('Y-m-d') === $e->format('Y-m-d')) {
            $sameHalf = $s->format('A') === $e->format('A');
            return $s->format('D, M j, Y, ') . $s->format($sameHalf ? 'g:i' : 'g:i A') . ' - ' . $e->format('g:i A') . $label;
        }
        return $s->format('D, M j, Y, g:i A') . ' - ' . $e->format('D, M j, Y, g:i A') . $label;
    }

    /** $zone when it is a valid IANA name, else null. */
    public static function validZone(?string $zone): ?string {
        $zone = trim((string)$zone);
        if ($zone === '' || strcasecmp($zone, 'automatic') === 0) {
            return null;
        }
        try {
            new \DateTimeZone($zone);
        } catch (\Exception) {
            return null;
        }
        return $zone;
    }

    /**
     * A signed link to the .ics endpoint. The payload is the event, so the endpoint needs no storage
     * and cannot be used to make a calendar file the server did not sign.
     *
     * @param array<string, mixed> $event
     * @return array{e: string, s: string}
     */
    public static function signedPayload(array $event, string $secret): array {
        $description = (string)($event['description'] ?? '');
        if (mb_strlen($description) > 600) {
            $description = mb_substr($description, 0, 599) . "\u{2026}";
        }
        $payload = rtrim(strtr(base64_encode(json_encode([
            't' => (string)$event['title'],
            's' => $event['start']->getTimestamp(),
            'n' => $event['end']->getTimestamp(),
            'a' => !empty($event['allDay']),
            'd' => $description,
            'u' => (string)($event['url'] ?? ''),
            'r' => (string)($event['rrule'] ?? ''),
            'z' => (string)($event['timezone'] ?? ''),
            'i' => (string)($event['uid'] ?? ''),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR)), '+/', '-_'), '=');
        return ['e' => $payload, 's' => hash_hmac('sha256', $payload, $secret)];
    }

    /** The event inside a payload whose signature checks out, else null. */
    public static function verifyPayload(string $payload, string $signature, string $secret): ?array {
        if ($payload === '' || !hash_equals(hash_hmac('sha256', $payload, $secret), $signature)) {
            return null;
        }
        $json = base64_decode(strtr($payload, '-_', '+/'), true);
        $data = $json === false ? null : json_decode($json, true);
        if (!is_array($data) || !isset($data['t'], $data['s'], $data['n'])) {
            return null;
        }
        return [
            'title' => (string)$data['t'],
            'start' => (new \DateTimeImmutable('@' . (int)$data['s'])),
            'end' => (new \DateTimeImmutable('@' . (int)$data['n'])),
            'allDay' => !empty($data['a']),
            'description' => (string)($data['d'] ?? ''),
            'url' => (string)($data['u'] ?? ''),
            'rrule' => (string)($data['r'] ?? ''),
            'timezone' => self::validZone($data['z'] ?? '') ?? '',
            'uid' => (string)($data['i'] ?? ''),
        ];
    }
}

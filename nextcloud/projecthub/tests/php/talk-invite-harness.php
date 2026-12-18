<?php
// Drives TalkMeeting and TalkInviteEMailTemplate against a minimal stand-in for OC\Mail\EMailTemplate
// (the real class lives in Nextcloud server, which is not available here). Prints JSON for
// tests/talk-invite.test.mjs; with argv[1] = a directory it also writes sample-invite.html there.
declare(strict_types=1);

namespace OC\Mail {
    // Member names follow the real class (htmlBody, plainBody, tail, ensureBodyIsClosed, inlineImages),
    // because TalkInviteEMailTemplate overrides addHeading, addBodyText, addBodyListItem, addFooter and
    // getInlineImages and writes to those members directly. Keep it in step with each new override.
    class EMailTemplate {
        protected bool $footerAdded = false;
        public string $htmlBody = '';
        public string $plainBody = '';
        protected string $tail = '<!-- tail -->';
        // NC 34 returns the theming logo (and any other cid: part) from getInlineImages(); tests set it directly.
        public array $inlineImages = [];
        public function __construct(protected $themingDefaults, protected $urlGenerator, protected $l10nFactory, protected string $emailId, protected array $data) {}
        public function addHeading(string $title, $plainTitle = ''): void {
            $this->htmlBody .= '<h1 style="font-size:20px;margin:0 0 12px">' . htmlspecialchars($title) . '</h1>';
            $this->plainBody .= $title . PHP_EOL;
        }
        public function addBodyText(string $text, $plainText = ''): void {
            $this->htmlBody .= '<p style="font-size:14px;line-height:1.5;margin:0 0 14px">' . $text . '</p>';
            $this->plainBody .= ($plainText === '' ? strip_tags($text) : $plainText) . PHP_EOL;
        }
        public function addBodyListItem(string $text, string $metaInfo = '', string $icon = '', $plainText = '', $plainMetaInfo = '', $plainIndent = 0): void {
            $this->htmlBody .= '<p>' . ($icon === '' ? '' : '<img src="' . htmlspecialchars($icon, ENT_QUOTES) . '"> ') . $text . '</p>';
            $this->plainBody .= ($plainText === '' ? strip_tags($text) : $plainText) . PHP_EOL;
        }
        public function addBodyButton(string $text, string $url, $plain = ''): void {
            $this->htmlBody .= '<p><a href="' . htmlspecialchars($url, ENT_QUOTES) . '" style="display:inline-block;background:' . $this->themingDefaults->getDefaultColorPrimary()
                . ';color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px">' . htmlspecialchars($text) . '</a></p>';
            $this->plainBody .= $text . ': ' . $url . PHP_EOL;
        }
        protected function ensureBodyIsClosed(): void {}
        public function addFooter(string $text = '', ?string $lang = null): void {
            $this->footerAdded = true;
            $this->htmlBody .= '<hr><small>' . htmlspecialchars($text) . '</small>';
        }
        public function getInlineImages(): array {
            return $this->inlineImages;
        }
    }
}
namespace OCP {
    interface IConfig {}
    class Server {
        public static function get(string $c) {
            return new class implements IConfig { public function getSystemValueString(string $k, string $d = ''): string { return 'test-secret'; } };
        }
    }
}
namespace {
    require __DIR__ . '/../../lib/Mail/CalendarLinks.php';
    require __DIR__ . '/../../lib/Mail/TalkMeeting.php';
    require __DIR__ . '/../../lib/Mail/InviteContext.php';
    require __DIR__ . '/../../lib/Mail/TalkInviteEMailTemplate.php';

    use OCA\ProjectHub\Mail\InviteContext;
    use OCA\ProjectHub\Mail\TalkInviteEMailTemplate;
    use OCA\ProjectHub\Mail\TalkMeeting;

    $theme = new class { public function getDefaultColorPrimary(): string { return '#1f5f8b'; } };
    $urls = new class {
        public function linkToRouteAbsolute(string $r, array $p): string {
            return 'https://example.org/cloud' . match ($r) {
                'settings.PersonalSettings.index' => '/settings/user',
                'projecthub.invite.ics' => '/apps/projecthub/invite.ics?' . http_build_query($p),
            };
        }
    };

    $join = 'https://example.org/cloud/index.php/call/abc123xyz';
    $event = [
        'talk' => true, 'title' => 'Board check-in', 'rawLocation' => $join, 'url' => $join,
        'start' => new DateTimeImmutable('2026-11-14T15:00:00Z'), 'end' => new DateTimeImmutable('2026-11-14T16:30:00Z'),
        'allDay' => false, 'timezone' => 'America/Chicago', 'recipientTimezone' => 'Europe/Lisbon',
        'rrule' => 'FREQ=WEEKLY;INTERVAL=2', 'description' => 'Agenda in the project Collective.', 'uid' => 'uid-1',
    ];
    $render = function (string $emailId, array $data) use ($theme, $urls) {
        $t = new TalkInviteEMailTemplate($theme, $urls, null, $emailId, $data);
        $t->addHeading('Invitation');
        $t->addBodyText('Title: ' . ($data['meeting_title'] ?? ''), 'Title');
        $t->addFooter('Sent by Commons');
        return ['html' => $t->htmlBody, 'plain' => $t->plainBody];
    };
    $out = [];
    InviteContext::set($event);
    $data = ['meeting_title' => 'Board check-in', 'meeting_location' => $join];
    $out['talk'] = $render('dav.calendarInvite.REQUEST', $data);
    $out['otherEmail'] = $render('settings.Welcome', $data);
    $out['otherEvent'] = $render('dav.calendarInvite.REQUEST', ['meeting_title' => 'Lunch', 'meeting_location' => 'Cafe']);
    $out['cancel'] = $render('dav.calendarInvite.CANCEL', $data);
    InviteContext::set(null);
    $out['noContext'] = $render('dav.calendarInvite.REQUEST', $data);
    InviteContext::set(array_merge($event, ['recipientTimezone' => null, 'rrule' => null]));
    $out['noRecipientZone'] = $render('dav.calendarInvite.REQUEST', $data);
    InviteContext::set(array_merge($event, ['recipientTimezone' => null, 'timezone' => 'UTC']));
    $out['utcOnly'] = $render('dav.calendarInvite.REQUEST', $data);
    InviteContext::set(array_merge($event, ['allDay' => true, 'start' => new DateTimeImmutable('2026-11-14T00:00:00+14:00')]));
    $out['allDay'] = $render('dav.calendarInvite.REQUEST', $data);
    InviteContext::set(null);

    $own = 'example.org';
    $out['joinUrl'] = [
        TalkMeeting::joinUrl($join, $own), TalkMeeting::joinUrl('https://evil.example/call/abc123xyz', $own),
        TalkMeeting::joinUrl('https://example.org/cloud/', $own), TalkMeeting::joinUrl('Cafe', $own),
        TalkMeeting::joinUrl(null, $own), TalkMeeting::joinUrl('https://example.org/cloud/call/abc123xyz/', $own),
    ];
    $s = new DateTimeImmutable('2026-11-14T15:00:00Z');
    $e = new DateTimeImmutable('2026-11-14T16:30:00Z');
    $out['whenIn'] = [
        TalkMeeting::whenIn($s, $e, 'America/Chicago'),
        TalkMeeting::whenIn($s, $e, 'UTC'),
        TalkMeeting::whenIn($s, new DateTimeImmutable('2026-11-15T01:00:00Z'), 'Europe/Lisbon'),
        TalkMeeting::whenIn($s, $e, 'America/Chicago', true),
    ];
    $out['validZone'] = [TalkMeeting::validZone('Europe/Lisbon'), TalkMeeting::validZone('automatic'), TalkMeeting::validZone('Nope/Zone'), TalkMeeting::validZone('')];
    $signed = TalkMeeting::signedPayload($event, 'k');
    $back = TalkMeeting::verifyPayload($signed['e'], $signed['s'], 'k');
    $out['signed'] = [
        'roundTrip' => $back !== null && $back['title'] === 'Board check-in' && $back['rrule'] === 'FREQ=WEEKLY;INTERVAL=2' && $back['start']->getTimestamp() === $s->getTimestamp() && $back['timezone'] === 'America/Chicago',
        'wrongSecret' => TalkMeeting::verifyPayload($signed['e'], $signed['s'], 'other') === null,
        'tamperedPayload' => TalkMeeting::verifyPayload($signed['e'] . 'A', $signed['s'], 'k') === null,
        'tamperedSig' => TalkMeeting::verifyPayload($signed['e'], strrev($signed['s']), 'k') === null,
        'empty' => TalkMeeting::verifyPayload('', '', 'k') === null,
    ];
    $tpl = new TalkInviteEMailTemplate($theme, $urls, null, 'settings.Welcome', []);
    $png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
    $tpl->inlineImages = [
        ['cid' => 'logo', 'content' => $png, 'mimeType' => 'application/octet-stream'],
        ['cid' => 'typed', 'content' => $png, 'mimeType' => 'image/jpeg'],
        ['cid' => 'junk', 'content' => 'not an image', 'mimeType' => 'application/octet-stream'],
    ];
    $out['inlineImages'] = array_column($tpl->getInlineImages(), 'mimeType', 'cid');
    if (isset($argv[1])) {
        file_put_contents($argv[1] . '/sample-invite.html', '<!doctype html><meta charset=utf-8><body style="font-family:system-ui,sans-serif;background:#f4f6f8;margin:0;padding:24px"><div style="max-width:600px;margin:auto;background:#fff;padding:28px;border-radius:12px">' . $out['talk']['html'] . '</div>');
        file_put_contents($argv[1] . '/sample-invite.txt', $out['talk']['plain']);
    }
    echo json_encode($out, JSON_UNESCAPED_SLASHES);
}

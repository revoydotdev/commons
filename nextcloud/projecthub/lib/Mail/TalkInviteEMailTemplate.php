<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Mail;

use OC\Mail\EMailTemplate;

/**
 * Invitation emails for Talk meetings, closer to Zoom's: a prominent Join button, the time in the
 * organizer's zone (and the recipient's, when known), and one-click Add to Google / Outlook / Apple
 * calendar. Selected with `occ config:system:set mail_template_class --value 'OCA\ProjectHub\Mail\TalkInviteEMailTemplate'`.
 *
 * It changes nothing but invitations (`dav.calendarInvite.request`, matched case-insensitively) for an event that
 * InviteCapturePlugin recognised as a Talk meeting. Every other email, and every other calendar
 * invitation, goes through the parent class untouched. The iMIP code still adds the Title / When /
 * Location rows, the Accept / Decline buttons, the .ics attachment and its RSVP behaviour.
 *
 * Because this is the mail template class for every Nextcloud email, it also fixes one stock
 * bug for all of them. See getInlineImages().
 */
class TalkInviteEMailTemplate extends EMailTemplate {
    /** @var array<string, mixed>|null */
    private ?array $talk = null;

    /**
     * Email header for every Nextcloud email: a full-width banner in the theming primary colour with
     * the logo centred on it, cropped round and sized to nearly fill the banner's height. This
     * replaces the stock purple circle with the logo inside it. It uses the parent's vsprintf
     * placeholders: primary colour, logo src (cid:logo) and alt text (theming name). The fourth,
     * NC's 105px width/height attributes, is left out in favour of fixed 156px ones. Literal percent signs are
     * written as %%. Outlook desktop ignores border-radius, so there the logo (a white square
     * image) shows square.
     */
    protected string $header = <<<EOF
<table align="center" class="wrapper header float-center" role="presentation" bgcolor="%1\$s" style="Margin:0 auto;background:%1\$s;background-color:%1\$s;border-collapse:collapse;border-spacing:0;float:none;margin:0 auto;padding:0;text-align:center;vertical-align:top;width:100%%">
	<tr style="padding:0;text-align:center;vertical-align:top">
		<td align="center" bgcolor="%1\$s" style="Margin:0;background-color:%1\$s;border-collapse:collapse!important;margin:0;padding:8px 0;text-align:center;vertical-align:middle">
			<img class="logo float-center" src="%2\$s" alt="%3\$s" align="center" width="156" height="156" style="-ms-interpolation-mode:bicubic;border:0;border-radius:50%%;clear:both;display:block;float:none;margin:0 auto;outline:0;text-align:center;text-decoration:none;max-height:156px;max-width:156px;width:156px;height:156px">
		</td>
	</tr>
</table>
<table class="spacer float-center" role="presentation" style="Margin:0 auto;border-collapse:collapse;border-spacing:0;float:none;margin:0 auto;padding:0;text-align:center;vertical-align:top;width:100%%">
	<tbody>
	<tr style="padding:0;text-align:left;vertical-align:top">
		<td height="32px" style="Margin:0;border-collapse:collapse!important;font-size:32px;line-height:32px;margin:0;mso-line-height-rule:exactly;padding:0">&#xA0;</td>
	</tr>
	</tbody>
</table>
EOF;

    /**
     * Nextcloud 34 embeds the theming logo as an inline part (`cid:logo`) and types it with the stored
     * file's mimetype. Theming saves its images without an extension, so the file cache records them
     * as application/octet-stream, and the logo goes out untyped. Proton then shows it as a `logo.bin`
     * download, and other clients show the alt text inside the header (seen 2026-12-09). Sniff the
     * real type from the bytes whenever the stored one is not an image.
     */
    #[\Override]
    public function getInlineImages(): array {
        $images = parent::getInlineImages();
        foreach ($images as $i => $image) {
            if (str_starts_with((string)($image['mimeType'] ?? ''), 'image/')) {
                continue;
            }
            $info = @getimagesizefromstring((string)($image['content'] ?? ''));
            if (is_array($info) && !empty($info['mime'])) {
                $images[$i]['mimeType'] = $info['mime'];
            }
        }
        return $images;
    }

    private function talkEvent(): ?array {
        // Nextcloud 34 builds this id from IMipPlugin::METHOD_REQUEST, which is lowercase
        // ("dav.calendarInvite.request"). An exact match on "...REQUEST" silently dropped the Join
        // button and calendar links from every Talk invitation (found 2026-12-09).
        if (strcasecmp($this->emailId, 'dav.calendarInvite.REQUEST') !== 0) {
            return null;
        }
        $event = InviteContext::get();
        if ($event === null || empty($event['talk'])) {
            return null;
        }
        // The context is parked for the message being built; make sure this template is for it.
        if (($this->data['meeting_title'] ?? null) !== $event['title']
            || ($this->data['meeting_location'] ?? null) !== $event['rawLocation']) {
            return null;
        }
        return $event;
    }

    #[\Override]
    public function addHeading(string $title, $plainTitle = ''): void {
        parent::addHeading($title, $plainTitle);
        $this->talk = $this->talkEvent();
        if ($this->talk === null || $this->footerAdded) {
            return;
        }
        if (!empty($this->talk['recipientIsGuest'])) {
            // No account: the bare call link, where Talk asks for a name and lets them in as a guest.
            $this->addBodyButton('Join as guest', $this->talk['url'], 'Join as guest');
            return;
        }
        // Through /join, so a logged-out member is sent to the portal login and back to the call.
        $this->addBodyButton('Join meeting', TalkMeeting::joinLink($this->talk['url']) ?? $this->talk['url'], 'Join meeting');
    }

    /**
     * No footer on any Nextcloud email (2026-12-09): the stock "<name> - <slogan> / This is an
     * automatically sent email" block is dropped from the HTML and plain-text bodies. The body is
     * still closed exactly as the parent does, and a Talk invitation still gets its calendar block.
     */
    #[\Override]
    public function addFooter(string $text = '', ?string $lang = null): void {
        if ($this->footerAdded) {
            return;
        }
        if ($this->talk !== null) {
            $this->addCalendarBlock($this->talk);
        }
        $this->footerAdded = true;
        $this->ensureBodyIsClosed();
        $this->htmlBody .= $this->tail;
    }

    /**
     * Invitations: drop the "More options …" link IMipService::addMoreOptionsButton() adds under
     * Accept / Decline (2026-12-09). Everything else passes through.
     */
    #[\Override]
    public function addBodyText(string $text, $plainText = ''): void {
        if (str_starts_with($this->emailId, 'dav.calendarInvite.')
            && str_contains($text, '/apps/dav/invitation/moreOptions/')) {
            return;
        }
        parent::addBodyText($text, $plainText);
    }

    /**
     * Embeds list-item icons instead of linking them. The invitation rows (title, time, location,
     * description, ...) use absolute URLs to core/img/caldav/*.png, and those remote images made
     * mail clients ask to load remote content (2026-12-09). Only icons served from this Nextcloud's
     * own core/ or apps/ tree are embedded. Anything else keeps its URL.
     */
    #[\Override]
    public function addBodyListItem(
        string $text,
        string $metaInfo = '',
        string $icon = '',
        $plainText = '',
        $plainMetaInfo = '',
        $plainIndent = 0,
    ): void {
        parent::addBodyListItem($text, $metaInfo, $this->embedIcon($icon), $plainText, $plainMetaInfo, $plainIndent);
    }

    private function embedIcon(string $icon): string {
        if ($icon === '' || str_starts_with($icon, 'cid:')) {
            return $icon;
        }
        try {
            $path = parse_url($icon, PHP_URL_PATH);
            if (!is_string($path) || str_contains($path, '..')) {
                return $icon;
            }
            // The webroot (/cloud here) is not reliable from CLI or cron, so match the tail instead.
            if (!preg_match('#(?:^|/)((?:core|apps)/[A-Za-z0-9_./-]+\.(?:png|jpe?g|gif))$#', $path, $m)) {
                return $icon;
            }
            $path = '/' . $m[1];
            $file = \OC::$SERVERROOT . $path;
            if (!is_file($file)) {
                return $icon;
            }
            $name = 'icon-' . substr(sha1($path), 0, 12);
            foreach ($this->inlineImages as $image) {
                if (($image['name'] ?? null) === $name) {
                    return 'cid:' . $name;
                }
            }
            $content = (string)file_get_contents($file);
            $info = @getimagesizefromstring($content);
            if (!is_array($info) || empty($info['mime'])) {
                return $icon;
            }
            $this->inlineImages[] = ['name' => $name, 'content' => $content, 'mimeType' => $info['mime']];
            return 'cid:' . $name;
        } catch (\Throwable) {
            return $icon;
        }
    }

    /** @param array<string, mixed> $event */
    private function addCalendarBlock(array $event): void {
        $allDay = !empty($event['allDay']);
        $start = $event['start'];
        $end = $event['end'];
        $when = $allDay ? $start->format('D, M j, Y') : TalkMeeting::whenIn($start, $end, 'UTC');
        $localZone = TalkMeeting::validZone($event['recipientTimezone'] ?? null)
            ?? TalkMeeting::validZone($event['timezone'] ?? null);
        if (!$allDay && $localZone !== null && (new \DateTimeZone($localZone))->getLocation() !== false
            && !in_array($localZone, ['UTC', 'Etc/UTC', 'Etc/GMT'], true)) {
            $when .= ' / ' . TalkMeeting::whenIn($start, $end, $localZone);
        }
        $lines = ['Time: ' . $when];
        $repeats = CalendarLinks::describeRrule($event['rrule'] ?? null);
        if ($repeats !== null) {
            $lines[] = 'Repeats: ' . $repeats;
        }
        $this->addBodyText(
            implode('<br>', array_map('htmlspecialchars', $lines)),
            implode(PHP_EOL, $lines),
        );
        $settingsUrl = $this->urlGenerator->linkToRouteAbsolute('settings.PersonalSettings.index', []) . '#vue-timezone-section';
        $this->addBodyText(
            '<a href="' . htmlspecialchars($settingsUrl, ENT_QUOTES) . '">Set your default time zone</a>',
            'Set your default time zone: ' . $settingsUrl,
        );

        // Add to calendar.
        $links = [
            ['Google Calendar', CalendarLinks::google($event)],
            ['Outlook.com', CalendarLinks::outlook($event, 'live')],
            ['Microsoft 365', CalendarLinks::outlook($event, 'office365')],
        ];
        $icsUrl = $this->icsUrl($event);
        if ($icsUrl !== null) {
            $links[] = ['Apple Calendar', $icsUrl];
        }
        $color = $this->themingDefaults->getDefaultColorPrimary();
        $html = '<strong>Add to calendar</strong><br>';
        $plain = 'Add to calendar:';
        foreach ($links as [$label, $url]) {
            $html .= '<a href="' . htmlspecialchars($url, ENT_QUOTES) . '" style="display:inline-block;margin:6px 8px 0 0;padding:6px 12px;border:1px solid '
                . htmlspecialchars($color) . ';border-radius:8px;color:' . htmlspecialchars($color) . ';text-decoration:none;font-size:14px">'
                . htmlspecialchars($label) . '</a>';
            $plain .= PHP_EOL . '  ' . $label . ': ' . $url;
        }
        if (!empty($event['rrule'])) {
            $note = 'Outlook links add the first meeting only; use the Apple Calendar (.ics) link for the whole series.';
            $html .= '<br><small>' . htmlspecialchars($note) . '</small>';
            $plain .= PHP_EOL . '  (' . $note . ')';
        }
        $this->addBodyText($html, $plain);
    }

    /** Signed .ics download (InviteIcsController), so Apple Calendar has a link, not only an attachment. */
    private function icsUrl(array $event): ?string {
        try {
            $secret = \OCP\Server::get(\OCP\IConfig::class)->getSystemValueString('secret');
            if ($secret === '') {
                return null;
            }
            return $this->urlGenerator->linkToRouteAbsolute(
                'projecthub.invite.ics',
                TalkMeeting::signedPayload($event, $secret),
            );
        } catch (\Throwable) {
            return null;
        }
    }
}

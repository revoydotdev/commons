<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Dav;

use OCA\ProjectHub\Mail\InviteContext;
use OCA\ProjectHub\Mail\TalkMeeting;
use OCP\IConfig;
use OCP\IURLGenerator;
use OCP\IUserManager;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\VObject\ITip\Message;
use Sabre\VObject\Component\VEvent;

/**
 * Parks the event of a Talk meeting invitation in InviteContext just before Nextcloud's IMipPlugin
 * (priority 120) builds the email, so TalkInviteEMailTemplate can add the Join button and calendar
 * links. It sends nothing and never stops the scheduling message (it returns nothing), so RSVP and
 * the .ics attachment are exactly as stock. Registered through info.xml `<sabre><plugins>`.
 */
class InviteCapturePlugin extends ServerPlugin {
    public function __construct(
        private IURLGenerator $urlGenerator,
        private IUserManager $users,
        private IConfig $config,
    ) {
    }

    public function getPluginName(): string {
        return 'projecthub-invite-capture';
    }

    public function initialize(Server $server): void {
        // Before IMipPlugin::schedule (120).
        $server->on('schedule', [$this, 'capture'], 50);
    }

    public function capture(Message $message): void {
        InviteContext::set(null);
        try {
            if (strtoupper((string)$message->method) !== 'REQUEST') {
                return;
            }
            $vevent = $this->firstEvent($message);
            if ($vevent === null) {
                return;
            }
            $host = (string)parse_url($this->urlGenerator->getAbsoluteURL('/'), PHP_URL_HOST);
            $url = TalkMeeting::joinUrl(isset($vevent->LOCATION) ? (string)$vevent->LOCATION : null, $host)
                ?? TalkMeeting::joinUrl(isset($vevent->URL) ? (string)$vevent->URL : null, $host);
            if ($url === null || !isset($vevent->DTSTART)) {
                return;
            }
            $start = \DateTimeImmutable::createFromInterface($vevent->DTSTART->getDateTime());
            $end = isset($vevent->DTEND)
                ? \DateTimeImmutable::createFromInterface($vevent->DTEND->getDateTime())
                : $start->modify('+1 hour');
            $zone = $vevent->DTSTART->getDateTime()->getTimezone()->getName();
            InviteContext::set([
                'talk' => true,
                'url' => $url,
                'title' => isset($vevent->SUMMARY) ? (string)$vevent->SUMMARY : '',
                'start' => $start,
                'end' => $end,
                'allDay' => !$vevent->DTSTART->hasTime(),
                'description' => isset($vevent->DESCRIPTION) ? (string)$vevent->DESCRIPTION : '',
                'rrule' => isset($vevent->RRULE) ? (string)$vevent->RRULE : '',
                // An offset such as "+00:00" is not a zone name worth showing or sending.
                'timezone' => TalkMeeting::validZone($zone) ?? '',
                'uid' => isset($vevent->UID) ? (string)$vevent->UID : '',
                'rawLocation' => isset($vevent->LOCATION) ? (string)$vevent->LOCATION : '',
                'recipientTimezone' => $this->recipientZone(substr((string)$message->recipient, 7)),
                // No Nextcloud account: the email offers "Join as guest" (the bare call link), not the login link.
                'recipientIsGuest' => $this->isGuest(substr((string)$message->recipient, 7)),
            ]);
        } catch (\Throwable) {
            // Never let this break scheduling: the stock email goes out.
            InviteContext::set(null);
        }
    }

    private function firstEvent(Message $message): ?VEvent {
        $first = null;
        foreach ($message->message->VEVENT ?? [] as $vevent) {
            $first ??= $vevent;
            if (!isset($vevent->{'RECURRENCE-ID'})) {
                return $vevent;
            }
        }
        return $first;
    }

    /** True when no account on this server has $email, so the recipient can only join as a guest. */
    private function isGuest(string $email): bool {
        return $email !== '' && count($this->users->getByEmail($email)) === 0;
    }

    /** The recipient's own zone when they are a single local account that has set one, else null. */
    private function recipientZone(string $email): ?string {
        if ($email === '') {
            return null;
        }
        $matches = $this->users->getByEmail($email);
        if (count($matches) !== 1) {
            return null;
        }
        $uid = $matches[0]->getUID();
        // The Calendar app's own setting first; "automatic" means the browser zone Nextcloud stores in core.
        $zone = TalkMeeting::validZone($this->config->getUserValue($uid, 'calendar', 'timezone', ''))
            ?? TalkMeeting::validZone($this->config->getUserValue($uid, 'core', 'timezone', ''));
        return $zone;
    }
}

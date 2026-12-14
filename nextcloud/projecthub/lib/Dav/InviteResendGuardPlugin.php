<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Dav;

use OCA\DAV\CalDAV\CalendarObject;
use Sabre\DAV\INode;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\ITip\Message;
use Sabre\VObject\Reader;

/**
 * Stops an organizer's edit from re-emailing attendees who already had the invitation, unless
 * something material changed. When something material did change, raises SEQUENCE if the client
 * did not, because without that IMipPlugin silently sends nothing. See InviteChangeFilter.
 *
 * Order within one PUT:
 *   beforeWriteContent  5  this plugin compares the stored event with the incoming one
 *   beforeWriteContent 100 Sabre's Schedule plugin builds the iTip messages and emits 'schedule'
 *   schedule           100 local delivery (attendees' Nextcloud calendars still update)
 *   schedule           110 this plugin clears significantChange for unchanged attendees
 *   schedule           120 IMipPlugin, which skips the email when significantChange is false
 *
 * Fails open: any error leaves Nextcloud's stock behaviour (everyone is emailed).
 */
class InviteResendGuardPlugin extends ServerPlugin {
    /** @var array<string, true> */
    private array $skip = [];
    private ?string $uid = null;

    public function getPluginName(): string {
        return 'projecthub-invite-resend-guard';
    }

    public function initialize(Server $server): void {
        $server->on('beforeWriteContent', [$this, 'beforeWriteContent'], 5);
        $server->on('schedule', [$this, 'schedule'], 110);
    }

    /**
     * @param resource|string $data
     */
    public function beforeWriteContent($uri, INode $node, &$data, &$modified): void {
        $this->skip = [];
        $this->uid = null;
        if (!$node instanceof CalendarObject) {
            return;
        }
        try {
            if (is_resource($data)) {
                // Sabre's CalDAV and Schedule plugins accept a string here and convert streams themselves.
                $data = stream_get_contents($data);
            }
            $old = Reader::read($node->get());
            $new = Reader::read((string)$data);
            if (!$old instanceof VCalendar || !$new instanceof VCalendar) {
                return;
            }
            $filter = new InviteChangeFilter();
            $skip = $filter->unchangedAttendees($old, $new);
            if ($filter->bumpSequences($old, $new)) {
                // Sabre's Schedule plugin (priority 100) builds the iTip messages from this data,
                // and $modified tells the client to refetch rather than trust its ETag.
                $data = $new->serialize();
                $modified = true;
            }
            $this->skip = $skip;
            if ($this->skip !== []) {
                $this->uid = (string)($new->getBaseComponent()?->UID ?? '');
            }
        } catch (\Throwable) {
            $this->skip = [];
            $this->uid = null;
        }
    }

    public function schedule(Message $message): void {
        if ($this->skip === [] || strtoupper((string)$message->method) !== 'REQUEST') {
            return;
        }
        if ($this->uid === null || $this->uid === '' || (string)$message->uid !== $this->uid) {
            return;
        }
        if (isset($this->skip[strtolower((string)$message->recipient)])) {
            $message->significantChange = false;
        }
    }
}

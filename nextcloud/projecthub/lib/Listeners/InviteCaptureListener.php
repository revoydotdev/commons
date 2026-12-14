<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Listeners;

use OCA\DAV\Events\SabrePluginAuthInitEvent;
use OCA\ProjectHub\Dav\InviteCapturePlugin;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;

/**
 * Adds InviteCapturePlugin to every Sabre server DAV builds. SabrePluginAuthInitEvent is the one hook
 * all three of them dispatch (the HTTP server, the embedded server Talk's scheduleMeeting uses, and the
 * invitation-response server). `<sabre><plugins>` in info.xml is not enough: it only reaches the HTTP
 * server, so meetings scheduled from Talk would have been missed.
 *
 * @template-implements IEventListener<Event|SabrePluginAuthInitEvent>
 */
class InviteCaptureListener implements IEventListener {
    public function __construct(private InviteCapturePlugin $plugin) {
    }

    public function handle(Event $event): void {
        if ($event instanceof SabrePluginAuthInitEvent) {
            $event->getServer()->addPlugin($this->plugin);
        }
    }
}

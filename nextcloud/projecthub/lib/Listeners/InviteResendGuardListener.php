<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Listeners;

use OCA\DAV\Events\SabrePluginAuthInitEvent;
use OCA\ProjectHub\Dav\InviteResendGuardPlugin;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;

/**
 * Adds InviteResendGuardPlugin to every Sabre server DAV builds (same hook as InviteCaptureListener,
 * for the same reason: it is the one event the HTTP, embedded and invitation-response servers share).
 *
 * @template-implements IEventListener<Event|SabrePluginAuthInitEvent>
 */
class InviteResendGuardListener implements IEventListener {
    public function __construct(private InviteResendGuardPlugin $plugin) {
    }

    public function handle(Event $event): void {
        if ($event instanceof SabrePluginAuthInitEvent) {
            $event->getServer()->addPlugin($this->plugin);
        }
    }
}

<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Mail;

/**
 * The Talk meeting whose invitation email is being built right now.
 *
 * Nextcloud's iMIP plugin builds the email in the same request in which Sabre announces the
 * scheduling message, but hands the template only a few display strings, not the event. So
 * InviteCapturePlugin parks the event here just before IMipPlugin runs, and
 * TalkInviteEMailTemplate (created by the mailer with `new`, no injection) reads it back.
 * Request-scoped static state is the only channel between those two.
 */
final class InviteContext {
    /** @var array<string, mixed>|null */
    private static ?array $current = null;

    /** @param array<string, mixed>|null $event null when the message is not a Talk meeting */
    public static function set(?array $event): void {
        self::$current = $event;
    }

    /** @return array<string, mixed>|null */
    public static function get(): ?array {
        return self::$current;
    }
}

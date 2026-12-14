<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Notification;

use OCA\ProjectHub\Meeting\MeetingReminderService;
use OCA\ProjectHub\Meeting\ReminderSchedule;
use OCA\ProjectHub\Service\BoardService;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Notification\INotification;
use OCP\Notification\INotifier;
use OCP\Notification\UnknownNotificationException;

/** Renders the "someone commented on your Message Board post" notification. */
class Notifier implements INotifier {

    public function __construct(
        private IUserManager $users,
        private IURLGenerator $urlGenerator,
    ) {
    }

    public function getID(): string {
        return BoardService::APP;
    }

    public function getName(): string {
        return 'Project Hub';
    }

    public function prepare(INotification $notification, string $languageCode): INotification {
        if ($notification->getApp() === BoardService::APP && $notification->getObjectType() === MeetingReminderService::NOTIFY_OBJECT) {
            return $this->prepareMeeting($notification);
        }
        if ($notification->getApp() !== BoardService::APP || $notification->getObjectType() !== BoardService::NOTIFY_OBJECT) {
            throw new UnknownNotificationException();
        }
        if ($notification->getSubject() !== 'board_comment') {
            throw new UnknownNotificationException();
        }
        $p = $notification->getSubjectParameters();
        $actor = (string)($p['actor'] ?? '');
        $user = $actor !== '' ? $this->users->get($actor) : null;
        $name = $user !== null ? $user->getDisplayName() : ($actor !== '' ? $actor : 'Someone');
        $subject = (string)($p['subject'] ?? '');
        $postId = (int)$notification->getObjectId();

        $notification
            ->setRichSubject('{user} commented on {post}', [
                'user' => ['type' => 'user', 'id' => $actor, 'name' => $name],
                'post' => ['type' => 'highlight', 'id' => (string)$postId, 'name' => $subject],
            ])
            ->setParsedSubject($name . ' commented on "' . $subject . '"')
            ->setParsedMessage((string)($p['excerpt'] ?? ''))
            ->setLink($this->urlGenerator->linkToRouteAbsolute('projecthub.project.show', ['id' => (int)($p['project'] ?? 0)]) . '/board/' . $postId)
            ->setIcon($this->urlGenerator->getAbsoluteURL($this->urlGenerator->imagePath('projecthub', 'projecthub.svg')));
        return $notification;
    }

    /** "Board meeting starts in 1 hour" / "... is tomorrow" / "... was scheduled", with the time and a Join link. */
    private function prepareMeeting(INotification $notification): INotification {
        $kind = substr($notification->getSubject(), strlen('meeting_'));
        if (!str_starts_with($notification->getSubject(), 'meeting_')
            || !in_array($kind, [ReminderSchedule::KIND_SCHEDULED, ReminderSchedule::KIND_24H, ReminderSchedule::KIND_1H], true)) {
            throw new UnknownNotificationException();
        }
        $p = $notification->getSubjectParameters();
        $title = (string)($p['title'] ?? 'Meeting');
        $when = (string)($p['when'] ?? '');
        $notification
            ->setRichSubject('{meeting} ' . ReminderSchedule::phrase($kind), [
                'meeting' => ['type' => 'highlight', 'id' => (string)$notification->getObjectId(), 'name' => $title],
            ])
            ->setParsedSubject($title . ' ' . ReminderSchedule::phrase($kind))
            ->setParsedMessage($when)
            ->setLink((string)($p['join'] ?? ''))
            ->setIcon($this->urlGenerator->getAbsoluteURL($this->urlGenerator->imagePath('core', 'places/calendar.svg')));
        return $notification;
    }
}

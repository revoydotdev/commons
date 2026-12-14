<?php

declare(strict_types=1);

namespace OCA\ProjectHub\AppInfo;

use OCA\DAV\Events\SabrePluginAuthInitEvent;
use OCA\ProjectHub\Contacts\ExactMatchAddressBook;
use OCA\ProjectHub\Listeners\InviteCaptureListener;
use OCA\ProjectHub\Listeners\InviteResendGuardListener;
use OCA\ProjectHub\Listeners\LoadAssetsListener;
use OCA\ProjectHub\Listeners\MeetingCalendarListener;
use OCP\Calendar\Events\CalendarObjectCreatedEvent;
use OCP\Calendar\Events\CalendarObjectUpdatedEvent;
use OCA\ProjectHub\Notification\Notifier;
use OCA\ProjectHub\Service\EmailLevelProvider;
use OCA\ProjectHub\Service\EmailPreferenceService;
use OCA\ProjectHub\Service\GlobalAdmins;
use OCA\ProjectHub\Listeners\FirstLoginDefaultsListener;
use OCP\IConfig;
use OCP\AppFramework\App;
use OCP\User\Events\UserFirstTimeLoggedInEvent;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;
use OCP\AppFramework\Http\Events\BeforeTemplateRenderedEvent;
use OCP\Contacts\IManager as IContactsManager;

class Application extends App implements IBootstrap {
    public const APP_ID = 'projecthub';

    public function __construct(array $urlParams = []) {
        parent::__construct(self::APP_ID, $urlParams);
    }

    public function register(IRegistrationContext $context): void {
        $context->registerEventListener(
            BeforeTemplateRenderedEvent::class,
            LoadAssetsListener::class
        );
        // Talk meeting invitations: see Dav\InviteCapturePlugin and Mail\TalkInviteEMailTemplate.
        $context->registerEventListener(SabrePluginAuthInitEvent::class, InviteCaptureListener::class);
        // Editing an event re-mails only new attendees unless a material field changed: see Dav\InviteChangeFilter.
        $context->registerEventListener(SabrePluginAuthInitEvent::class, InviteResendGuardListener::class);
        $context->registerNotifierService(Notifier::class);
        // Meeting notices: see Meeting\MeetingReminderService.
        $context->registerEventListener(CalendarObjectCreatedEvent::class, MeetingCalendarListener::class);
        $context->registerEventListener(CalendarObjectUpdatedEvent::class, MeetingCalendarListener::class);
        $context->registerServiceAlias(EmailLevelProvider::class, EmailPreferenceService::class);
        // New members start with every notification off (see FirstLoginDefaultsListener).
        $context->registerEventListener(UserFirstTimeLoggedInEvent::class, FirstLoginDefaultsListener::class);
    }

    public function boot(IBootContext $context): void {
        // Calendar's attendee box finds an account by its whole email address or exact user id
        // (Contacts\ExactMatchAddressBook). Lazy: built only when something searches contacts.
        $container = $context->getAppContainer();
        $context->injectFn(static function (IContactsManager $contacts) use ($container): void {
            $contacts->register(static function (IContactsManager $cm) use ($container): void {
                $cm->registerAddressBook($container->get(ExactMatchAddressBook::class));
            });
        });
        // The global-admin group is configurable (app config `admin_group`, default org-admins).
        $context->injectFn(static function (IConfig $config): void {
            GlobalAdmins::configure($config->getAppValue('projecthub', 'admin_group', GlobalAdmins::DEFAULT_GROUP));
        });
    }
}

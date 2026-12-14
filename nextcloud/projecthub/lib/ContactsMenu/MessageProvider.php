<?php

declare(strict_types=1);

namespace OCA\ProjectHub\ContactsMenu;

use OCA\ProjectHub\Service\GlobalAdmins;
use OCA\ProjectHub\Service\ActiveContactsPolicy;
use OCP\Contacts\ContactsMenu\IActionFactory;
use OCP\Contacts\ContactsMenu\IEntry;
use OCP\Contacts\ContactsMenu\IProvider;
use OCP\IGroupManager;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\IUserSession;

/**
 * Contacts menu actions for the "<Group> – Active members" cards (UID ph-<uid>).
 *
 * Everyone gets one action: "Message <name>", which opens a Talk one-to-one chat. The cards
 * carry no email (ActiveContactsPolicy::vcard), so no mail action appears for members.
 * Global admins (org-admins) also get "Email <name>", built from the
 * account's address at render time.
 */
class MessageProvider implements IProvider {

    public function __construct(
        private IActionFactory $actions,
        private IURLGenerator $urls,
        private IUserManager $users,
        private IUserSession $session,
        private IGroupManager $groups,
    ) {
    }

    public function process(IEntry $entry): void {
        $uid = ActiveContactsPolicy::uidFromCardUid($entry->getProperty('UID'));
        if ($uid === null) {
            return;
        }
        $target = $this->users->get($uid);
        $viewer = $this->session->getUser();
        if ($target === null || $viewer === null || $viewer->getUID() === $target->getUID()) {
            return;
        }
        $name = $target->getDisplayName();

        $chat = $this->actions->newLinkAction(
            $this->urls->getAbsoluteURL($this->urls->imagePath('spreed', 'app-dark.svg')),
            'Message ' . $name,
            $this->urls->linkToRouteAbsolute('spreed.Page.index') . '?callUser=' . rawurlencode($target->getUID()),
            'projecthub',
        );
        $chat->setPriority(40);
        $entry->addAction($chat);

        // Global admins only (admin1, admin2, admin3), not the break-glass `admin`.
        if (!GlobalAdmins::isMemberVia($viewer->getUID(), fn (string $u, string $g): bool => $this->groups->isInGroup($u, $g))) {
            return;
        }
        $email = $target->getSystemEMailAddress();
        if ($email === null || $email === '') {
            return;
        }
        $mail = $this->actions->newEMailAction(
            $this->urls->getAbsoluteURL($this->urls->imagePath('core', 'actions/mail.svg')),
            'Email ' . $name,
            $email,
            'projecthub',
        );
        $mail->setPriority(5);
        $entry->addAction($mail);
    }
}

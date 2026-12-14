<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCA\ProjectHub\Mail\CalendarLinks;
use OCA\ProjectHub\Mail\TalkMeeting;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataDownloadResponse;
use OCP\AppFramework\Http\DataResponse;
use OCP\IConfig;
use OCP\IRequest;

/**
 * The "Apple Calendar" link in a Talk meeting invitation: serves the event as a calendar file.
 * The event travels in the URL, signed with the instance secret by TalkInviteEMailTemplate, so there
 * is nothing to store and nothing to guess. Anyone holding the email can open it, which is the same
 * reach as the .ics attached to that email.
 */
class InviteController extends Controller {
    public function __construct(
        string $appName,
        IRequest $request,
        private IConfig $config,
    ) {
        parent::__construct($appName, $request);
    }

    #[PublicPage]
    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function ics(string $e = '', string $s = ''): DataDownloadResponse|DataResponse {
        $event = TalkMeeting::verifyPayload($e, $s, $this->config->getSystemValueString('secret'));
        if ($event === null) {
            return new DataResponse('', Http::STATUS_NOT_FOUND);
        }
        $slug = trim((string)preg_replace('/[^a-z0-9]+/', '-', strtolower($event['title'])), '-');
        $name = ($slug === '' ? 'meeting' : substr($slug, 0, 60)) . '.ics';
        return new DataDownloadResponse(CalendarLinks::ics($event), $name, 'text/calendar; charset=utf-8');
    }
}

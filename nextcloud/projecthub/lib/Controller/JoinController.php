<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Controller;

use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\RedirectResponse;
use OCP\App\IAppManager;
use OCP\IAppConfig;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\IUserSession;

/**
 * GET /apps/projecthub/join/{token}: the Join link in meeting emails.
 *
 * Group chats are public Talk rooms, so the bare call link shows a logged-out member Talk's guest
 * page. This link instead sends anyone without a Nextcloud session through the portal SSO
 * (user_oidc → Authelia → portal login, which resumes the flow afterwards) and on to the call.
 * Someone already logged in goes straight to the call. It only ever redirects to this server's own
 * /call/<token>; the token is format-checked and nothing about the room is revealed.
 */
class JoinController extends Controller {
    public const INTENT_COOKIE = 'commons_login_intent';

    public function __construct(
        string $appName,
        IRequest $request,
        private IUserSession $userSession,
        private IURLGenerator $urlGenerator,
        private IAppManager $appManager,
        private IAppConfig $appConfig,
    ) {
        parent::__construct($appName, $request);
    }

    #[PublicPage]
    #[NoCSRFRequired]
    #[NoAdminRequired]
    public function join(string $token): RedirectResponse {
        if (!preg_match('/^[a-z0-9]{4,30}$/', $token)) {
            return new RedirectResponse($this->urlGenerator->linkToDefaultPageUrl());
        }
        $call = $this->urlGenerator->linkToRouteAbsolute('spreed.Page.showCall', ['token' => $token]);
        if ($this->userSession->isLoggedIn()) {
            return new RedirectResponse($call);
        }
        // Tells the portal login page this is a call ("Log In to Continue to Call"); see
        // readLoginIntent() in the portal. setcookie() directly, because Nextcloud's own
        // cookies are scoped to its /cloud webroot and the portal's /login cannot read them.
        if (!headers_sent()) {
            $host = preg_replace('/^www\./', '', (string)$this->request->getServerHost());
            $host = preg_replace('/:\d+$/', '', (string)$host);
            setcookie(self::INTENT_COOKIE, 'call', [
                'expires' => time() + 600,
                'path' => '/',
                'domain' => str_contains((string)$host, '.') ? '.' . $host : '',
                'secure' => true,
                'httponly' => false,
                'samesite' => 'Lax',
            ]);
        }
        if ($this->appManager->isEnabledForUser('user_oidc')) {
            $provider = $this->appConfig->getValueInt('projecthub', 'join_oidc_provider', 1);
            return new RedirectResponse($this->urlGenerator->linkToRouteAbsolute(
                'user_oidc.login.login',
                ['providerId' => $provider, 'redirectUrl' => $call],
            ));
        }
        return new RedirectResponse($this->urlGenerator->linkToRouteAbsolute('core.login.showLoginForm', ['redirect_url' => $call]));
    }
}

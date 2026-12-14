<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Listeners;

use OCA\ProjectHub\Service\ContextService;
use OCP\AppFramework\Services\IInitialState;
use OCP\AppFramework\Http\Events\BeforeTemplateRenderedEvent;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\IAppConfig;
use OCP\IURLGenerator;
use OCP\IRequest;
use OCP\IUserSession;
use OCP\Util;

/** @template-implements IEventListener<BeforeTemplateRenderedEvent> */
class LoadAssetsListener implements IEventListener {
    public function __construct(
        private IURLGenerator $urlGenerator,
        private IAppConfig $appConfig,
        private IRequest $request,
        private IUserSession $userSession,
        private ContextService $context,
        private IInitialState $initialState,
    ) {
    }

    public function handle(Event $event): void {
        if (!($event instanceof BeforeTemplateRenderedEvent)) {
            return;
        }

        // Order matters: addStyle() emits in call order. Tokens first, so every
        // later sheet (and Nextcloud's own chrome, via the --color-* overrides
        // in tokens.css) resolves against them.
        Util::addStyle('projecthub', 'tokens');
        Util::addStyle('projecthub', 'global');
        // 1.45.0: the header spyglass opens a field that stays (src/search/headerSearch.js), on every page.
        Util::addScript('projecthub', 'projecthub-search');

        // Preload the bundled Nunito file so the face is already in flight when
        // global.css declares it (font-display: swap would otherwise paint
        // fallback text first). The href must be byte-identical to the URL the
        // @font-face resolves to ('fonts/Nunito.woff2' relative to
        // css/global.css), or the browser fetches the font twice. Neither URL
        // carries a cache-busting query, so there is no version to mirror.
        // Fonts are always fetched in CORS mode, hence crossorigin even though
        // the file is same-origin.
        Util::addHeader('link', [
            'rel' => 'preload',
            'as' => 'font',
            'type' => 'font/woff2',
            'href' => $this->urlGenerator->linkTo('projecthub', 'css/fonts/Nunito.woff2'),
            'crossorigin' => 'anonymous',
        ]);

        $app = $event->getResponse()->getApp();

        // Project bar (src/bar): Collectives, Talk and the Files viewer. The script
        // renders nothing unless the object on screen belongs to one of the user's
        // projects. bar.css is namespaced (#projecthub-bar, body.ph-has-bar) and is
        // the only ProjectHub sheet Talk is allowed to load besides talk.css.
        if ($app === 'projecthub') {
            // The hub's own pages are always project context (header chrome rule).
            Util::addStyle('projecthub', 'bar');
        }
        if (in_array($app, ['collectives', 'spreed', 'files'], true)) {
            Util::addStyle('projecthub', 'bar');
            Util::addScript('projecthub', 'projecthub-bar');
        }

        // Collectives-only: Basecamp-style card layout + widgets.
        // (The hub landing page loads projecthub.css itself, from HomeController, plus
        // projecthub-landing.css, which Collectives never needs.)
        if ($app === 'collectives') {
            // A collective's landing page sends the user to its ProjectHub
            // project home (?ph=wiki keeps the wiki readme reachable). Off
            // until enabled: occ config:app:set projecthub redirect_landing --value=1 --type=boolean
            if ($this->appConfig->getValueBool('projecthub', 'redirect_landing', false)) {
                Util::addScript('projecthub', 'projecthub-collectives-redirect');
                // Collectives strips the query string before the deferred redirect script runs,
                // so ?ph=wiki is handed over in the page itself.
                if ($this->request->getParam('ph') === 'wiki') {
                    $this->initialState->provideInitialState('wikiLanding', true);
                }
            }
            Util::addStyle('projecthub', 'projecthub');
            Util::addScript('projecthub', 'projecthub-widgets');
        } elseif ($app === 'spreed') {
            // Resolve the first room before Talk's Vue app mounts. The browser-side
            // /api/context request used to switch a stock room into the project
            // layout after first paint, causing a visible multi-stage load.
            if (preg_match('~/call/([A-Za-z0-9]+)(?:/|$)~', $this->request->getPathInfo(), $match) === 1) {
                $token = $match[1];
                $uid = $this->userSession->getUser()?->getUID();
                try {
                    $project = $uid !== null ? $this->context->lookup($uid, 'spreed', $token) : null;
                    $this->initialState->provideInitialState('talkContext', ['token' => $token, 'context' => $project]);
                } catch (\Throwable) {
                    // A context lookup failure must never prevent Talk itself loading.
                    // The bar's normal API lookup remains available as a fallback.
                }
            }
            // Talk-only. Never load projecthub.css / projecthub-widgets.js
            // here: they hide navigation and sidebars in Collectives.
            Util::addStyle('projecthub', 'talk');
            Util::addScript('projecthub', 'projecthub-talk');
        }
    }
}

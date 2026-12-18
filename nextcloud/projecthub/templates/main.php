<?php
/** @var array $_ */
/** @var \OCP\IL10N $l */
$allCards = $_['cards'] ?? [];
$logoUrl = (string)($_['welcomeLogoSrc'] ?? '');
$cards = array_values(array_filter($allCards, static fn(array $c): bool => empty($c['archived'])));
$archivedCards = array_values(array_filter($allCards, static fn(array $c): bool => !empty($c['archived'])));
$byName = static fn(array $a, array $b): int => strcasecmp($a['name'], $b['name']);
usort($archivedCards, $byName);
$dockCards = array_values(array_filter($cards, static fn(array $c): bool => !empty($c['pinned'])));
// Featured groups (app config `featured_projects`) leave their category and sit centred at the top.
$featuredCards = array_values(array_filter($cards, static fn(array $c): bool => isset($c['featured'])));
usort($featuredCards, static fn(array $a, array $b): int => $a['featured'] <=> $b['featured']);
$listedCards = array_values(array_filter($cards, static fn(array $c): bool => !isset($c['featured'])));
// Sections between Pinned and Archived, in display order. The list is data
// (app config `categories`, see CategoryService); a card's `category` comes
// from CategoryService::categoryFor(). Empty categories are not rendered here.
$sectionDefs = [];
foreach (($_['categories'] ?? []) as $def) {
    $sectionDefs[(string)$def['key']] = (string)$def['label'];
}
if ($sectionDefs === []) {
    $sectionDefs = ['other' => 'Other groups'];
}
$fallbackKey = isset($sectionDefs['other']) ? 'other' : (string)array_key_first($sectionDefs);
$sections = [];
foreach ($sectionDefs as $key => $_def) {
    $sections[$key] = [];
}
foreach ($listedCards as $c) {
    $key = isset($sections[$c['category'] ?? '']) ? $c['category'] : $fallbackKey;
    $sections[$key][] = $c;
}
foreach ($sections as $key => $list) {
    usort($list, $byName);
    $sections[$key] = $list;
}

if (!function_exists('renderProjectCard')) {
function renderProjectCard(array $c): void {
?>
    <li class="ph-card ph-color-<?php p((string)$c['color']); ?>"
        data-id="<?php p((string)$c['id']); ?>"
        data-name="<?php p(strtolower($c['name'])); ?>">
        <button class="ph-pin<?php if ($c['pinned']) { ?> is-pinned<?php } ?>"
                type="button"
                aria-label="<?php p($c['pinned'] ? 'Unpin ' . $c['name'] . ' from Top of Home Page' : 'Pin ' . $c['name'] . ' to Top of Home Page'); ?>"
                aria-pressed="<?php p($c['pinned'] ? 'true' : 'false'); ?>"
                title="<?php p($c['pinned'] ? 'Unpin from Top of Home Page' : 'Pin to Top of Home Page'); ?>"></button>
        <a class="ph-card-link" href="<?php p(\OCP\Server::get(\OCP\IURLGenerator::class)->linkToRoute('projecthub.project.show', ['id' => $c['id']])); ?>">
            <div class="ph-card-head">
                <?php if ($c['emoji'] !== '') { ?>
                <span class="ph-emoji" aria-hidden="true"><?php p($c['emoji']); ?></span>
                <?php } else { ?>
                <span class="ph-emoji ph-emoji--icon" aria-hidden="true"></span>
                <?php } ?>
                <div class="ph-card-title">
                    <h3 class="ph-name"><?php p($c['name']); ?></h3>
                    <?php if ($c['private']) { ?>
                    <span class="ph-private">Private</span>
                    <?php } ?>
                    <?php if (!empty($c['role'])) { ?>
                    <span class="ph-role ph-role--<?php p($c['role']); ?>"><?php p($c['role'] === 'chair' ? 'Chair' : 'Active'); ?></span>
                    <?php } ?>
                    <p class="ph-description"><?php p($c['description']); ?></p>
                    <span class="ph-card-cta">Open group <span aria-hidden="true">→</span></span>
                </div>
            </div>
        </a>
    </li>
<?php
}
}
?>
<div id="app-content">
    <div id="projecthub-app" class="ph-app">
        <div class="ph-welcome">
            <?php if ($logoUrl !== '') { ?>
            <img class="ph-welcome-logo" src="<?php p($logoUrl); ?>" alt="" width="144" height="144">
            <?php } ?>
            <p class="ph-welcome-title">Welcome to Commons's <span class="ph-welcome-subtitle">Workflow Management Platform</span></p>
        </div>

        <?php if (!empty($_['showNotifyIntro'])) {
            // Copy comes from HomeController::NOTIFY_INTRO_COPY; the v1 text is the fallback when it is absent.
            $intro = is_array($_['notifyIntro'] ?? null) ? $_['notifyIntro'] : [];
            $introText = static fn(string $key, string $fallback): string
                => isset($intro[$key]) && is_string($intro[$key]) && $intro[$key] !== '' ? $intro[$key] : $fallback;
        ?>
        <section class="ph-intro" id="ph-notify-intro" aria-labelledby="ph-intro-title">
            <div class="ph-intro-text">
                <h2 id="ph-intro-title"><?php p($introText('title', 'Choose how your groups notify you')); ?></h2>
                <p><?php p($introText('body', 'Every group sends you all of its activity until you change it. For each group you can keep all activity, get only mentions and direct replies, or turn notifications off.')); ?></p>
            </div>
            <div class="ph-intro-actions">
                <a class="ph-intro-primary" href="<?php p((string)($_['notificationsUrl'] ?? '')); ?>"><?php p($introText('primary', 'Set notifications')); ?></a>
                <button type="button" class="ph-intro-dismiss" data-ph-intro-dismiss><?php p($introText('dismiss', 'Not now')); ?></button>
            </div>
        </section>
        <?php } ?>

        <section class="ph-calendar-section" id="ph-calendar" aria-labelledby="ph-calendar-title">
            <h2 class="ph-cal-label" id="ph-calendar-title">Calendar</h2>
            <div class="ph-calendar">
                <div class="ph-calendar-layout">
                    <div class="ph-cal-month" data-ph-cal-month aria-label="Month calendar">
                        <div class="ph-cal-loading"><span class="ph-cal-spinner"></span><p>Loading meetings from Basecamp… (first load can take a moment)</p></div>
                    </div>
                    <div class="ph-cal-upcoming">
                        <h3 class="ph-cal-upcoming-title">Upcoming Meetings</h3>
                        <div class="ph-calendar-body" data-ph-cal-body aria-busy="true" aria-live="polite">
                            <div class="ph-cal-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <header class="ph-header">
            <div class="ph-header-row">
                <div class="ph-title-block">
                    <h1>Join Our Working Groups Below</h1>
                </div>
                <div class="ph-header-controls">
                <a class="ph-options-link" href="<?php p((string)($_['optionsUrl'] ?? '')); ?>">Notifications</a>
                <?php if (($_['manageUrl'] ?? '') !== '') { ?>
                <a class="ph-options-link ph-manage-link" href="<?php p((string)$_['manageUrl']); ?>">Manage Groups</a>
                <?php } ?>
                <div class="ph-layout-toggle" role="group" aria-label="Layout">
                    <button type="button" class="ph-layout-btn" data-layout="grid" aria-pressed="true" title="Grid view">
                        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="1.5" width="5" height="5" rx="1"/><rect x="9.5" y="1.5" width="5" height="5" rx="1"/><rect x="1.5" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/></svg>
                        <span>Grid</span>
                    </button>
                    <button type="button" class="ph-layout-btn" data-layout="list" aria-pressed="false" title="List view">
                        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="2.5" width="13" height="2.5" rx="1"/><rect x="1.5" y="6.75" width="13" height="2.5" rx="1"/><rect x="1.5" y="11" width="13" height="2.5" rx="1"/></svg>
                        <span>List</span>
                    </button>
                </div>
                </div>
            </div>
            <?php $live = $_['liveEvent'] ?? null; ?>
            <?php if (is_array($live)) { ?>
                <section class="ph-live" aria-label="Live event">
                    <a class="ph-live-btn" href="<?php p($live['url']); ?>">
                        <span class="ph-live-dot" aria-hidden="true"></span>
                        <span class="ph-live-text">
                            <span class="ph-live-label"><?php p($live['label']); ?></span>
                            <span class="ph-live-name"><?php p($live['name']); ?></span>
                        </span>
                        <span class="ph-live-arrow" aria-hidden="true">&rarr;</span>
                    </a>
                </section>
            <?php } elseif (!empty($featuredCards)) { ?>
                <section class="ph-featured" aria-label="Featured">
                    <ul class="ph-cards ph-cards-featured">
                        <?php foreach ($featuredCards as $c) { renderProjectCard($c); } ?>
                    </ul>
                </section>
            <?php } ?>
            <?php if (!empty($cards)) { ?>
                <section class="ph-dock" aria-labelledby="ph-dock-title"<?php if (empty($dockCards)) { ?> hidden<?php } ?>>
                    <div class="ph-section-heading">
                        <div>
                            <h2 id="ph-dock-title">Pinned</h2>
                        </div>
                    </div>
                    <ul class="ph-cards ph-cards-dock">
                        <?php foreach ($dockCards as $c) { renderProjectCard($c); } ?>
                    </ul>
                </section>
            <?php } ?>
        </header>

        <?php if (empty($cards) && empty($archivedCards)): ?>
            <div class="ph-empty">
                <div class="ph-empty-icon">🗂️</div>
                <h2>No groups yet</h2>
                <p>You're not in any groups yet — ask an admin to add you to a group team.</p>
            </div>
        <?php elseif (!empty($cards)): ?>

            <div id="ph-directory" class="ph-directory">
                <?php foreach ($sections as $key => $list) { if (empty($list)) { continue; } ?>
                <section class="ph-category ph-category--<?php p($key); ?>" aria-labelledby="ph-category-<?php p($key); ?>">
                    <div class="ph-section-heading">
                        <div>
                            <h2 id="ph-category-<?php p($key); ?>"><?php p($sectionDefs[$key]); ?></h2>
                        </div>
                    </div>
                    <ul class="ph-cards ph-cards-directory">
                        <?php foreach ($list as $c) { renderProjectCard($c); } ?>
                    </ul>
                </section>
                <?php } ?>
            </div>
        <?php endif; ?>

        <?php if (!empty($archivedCards)): ?>
            <details id="ph-archived" class="ph-archived">
                <summary class="ph-archived-summary">
                    <span class="ph-archived-title">Archived</span>
                    <span class="ph-archived-count"><?php p((string)count($archivedCards)); ?></span>
                    <span class="ph-archived-note">Visible to admins only</span>
                </summary>
                <ul class="ph-cards ph-cards-archived">
                    <?php foreach ($archivedCards as $c) { renderProjectCard($c); } ?>
                </ul>
            </details>
        <?php endif; ?>
    </div>
</div>

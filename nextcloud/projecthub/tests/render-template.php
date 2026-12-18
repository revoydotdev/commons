<?php

declare(strict_types=1);

namespace OCP {
    interface IURLGenerator {}
    final class Server {
        public static function get(string $cls): object {
            return new class {
                public function linkToRoute(string $r, array $p = []): string { return '/apps/projecthub/p/' . ($p['id'] ?? ''); }
            };
        }
    }
}

namespace {
    function p(mixed $value): void {
        echo htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }

    function fail(string $msg): void {
        fwrite(STDERR, $msg . "\n");
        exit(1);
    }

    function card(int $i, bool $archived = false): array {
        return [
            'id' => $i,
            'name' => 'Project ' . str_pad((string)$i, 2, '0', STR_PAD_LEFT),
            'slug' => 'project-' . $i,
            'emoji' => '',
            'url' => '/project/' . $i,
            'description' => $i === 1 ? 'A useful project description.' : '',
            'pinned' => $i === 1,
            'lastVisit' => 0,
            'private' => false,
            'color' => ($i % 8) + 1,
            'archived' => $archived,
            'category' => ['hubs', 'working-groups', 'other', 'admin'][$i % 4],
        ];
    }

    function render(array $cards): string {
        $_ = ['cards' => $cards, 'categories' => [
            ['key' => 'hubs', 'label' => 'Regional Hubs'],
            ['key' => 'working-groups', 'label' => 'Working Groups'],
            ['key' => 'other', 'label' => 'Other groups'],
            ['key' => 'admin', 'label' => 'Admin'],
        ], 'welcomeLogoSrc' => '/cloud/apps/theming/image/logoheader?v=1'];
        ob_start();
        require dirname(__DIR__) . '/templates/main.php';
        return (string)ob_get_clean();
    }

    // 14 live projects, one pinned: the dock holds only the pinned card.
    $live = array_map(fn($i) => card($i), range(1, 14));
    $html = render($live);
    if (substr_count($html, 'class="ph-card ') !== 15) fail('Expected 1 pinned dock card and 14 directory cards');
    if (!str_contains($html, '>Pinned<') || str_contains($html, 'recent')) fail('Dock must be pinned-only, no recent');
    if (str_contains($html, 'ph-dock-empty') || str_contains($html, 'Nothing pinned yet')) fail('Pinned helper text must be gone');
    if (preg_match('/class="ph-dock" aria-labelledby="ph-dock-title" hidden/', $html)) fail('Pinned section must show when something is pinned');
    if (!str_contains($html, 'Welcome to Commons\'s <span class="ph-welcome-subtitle">Workflow Management Platform</span>') || !str_contains($html, 'class="ph-welcome-logo" src="/cloud/apps/theming/image/logoheader?v=1"')) fail('Welcome banner with logo missing');
    if (strpos($html, 'ph-welcome') > strpos($html, 'class="ph-header"')) fail('Welcome banner must come first');
    if (!str_contains($html, 'aria-pressed="true"')) fail('Pinned state was not rendered');

    if (str_contains($html, 'Return to Website')) fail('Return to Website pill must be gone');
    if (str_contains($html, 'keep close') || str_contains($html, 'Standing working groups') || str_contains($html, 'ph-tagline')) fail('Helper text must be gone');
    if (substr_count($html, 'class="ph-layout-btn"') !== 2 || !str_contains($html, 'data-layout="list"')) fail('Grid/List toggle missing');
    if (strpos($html, 'ph-layout-toggle') > strpos($html, '>Pinned</h2>')) fail('Layout toggle must sit in the header above the groups');
    $order = array_map(fn($h) => strpos($html, '>' . $h . '</h2>'), ['Pinned', 'Regional Hubs', 'Working Groups', 'Other groups', 'Admin']);
    if (in_array(false, $order, true) || $order !== array_values(array_unique($order)) || $order !== (function ($o) { sort($o); return $o; })($order)) fail('Sections must render Pinned, Regional Hubs, Working Groups, Other groups, Admin in order');
    $hubs = substr($html, $order[1], $order[2] - $order[1]);
    if (substr_count($hubs, 'class="ph-card ') !== 3 || !str_contains($hubs, 'Project 04')) fail('Hubs section must hold exactly the hub cards');

    // An empty category renders no heading.
    $html = render([card(4), card(8)]);
    if (str_contains($html, '>Working Groups</h2>')) fail('Empty category must not render');

    // Nothing pinned: hint visible, dock list hidden.
    $html = render(array_map(function ($i) { $c = card($i); $c['pinned'] = false; return $c; }, range(1, 3)));
    if (!preg_match('/class="ph-dock" aria-labelledby="ph-dock-title" hidden/', $html)) fail('Pinned section must hide when nothing is pinned');
    if (!str_contains($html, 'id="ph-directory"')) fail('Directory must be present');
    if (str_contains($html, 'ph-archived')) fail('Archived section must not render without archived cards');

    // 14 live + 3 archived: archived appear only in the collapsed section, last.
    $html = render(array_merge($live, [card(20, true), card(21, true), card(22, true)]));
    if (substr_count($html, 'class="ph-card ') !== 18) fail('Expected 15 live cards plus 3 archived');
    if (preg_match('/<details id="ph-archived" class="ph-archived"\s*>/', $html) !== 1) fail('Archived section must be a <details> closed by default');
    if (str_contains($html, '<details id="ph-archived" class="ph-archived" open')) fail('Archived must be collapsed');
    $archivedPos = strpos($html, 'id="ph-archived"');
    if ($archivedPos === false || $archivedPos < strpos($html, 'id="ph-directory"')) fail('Archived must come after the directory');
    $before = substr($html, 0, $archivedPos);
    if (str_contains($before, 'Project 20')) fail('Archived card leaked into dock/directory');
    if (!str_contains($html, '>Archived<')) fail('Missing Archived header');

    // Only archived cards (admin with nothing live): no empty state, only the archive.
    $html = render([card(30, true)]);
    if (str_contains($html, 'No groups yet')) fail('Empty state must not show when archived cards exist');
    if (substr_count($html, 'class="ph-card ') !== 1) fail('Expected a single archived card');

    // Role badge: only chair and active cards get one; observers and null get none.
    $roleCards = [card(2), card(3), card(4)];
    $roleCards[0]['role'] = 'chair';
    $roleCards[1]['role'] = 'active';
    $roleCards[2]['role'] = null;
    $html = render($roleCards);
    if (!str_contains($html, '<span class="ph-role ph-role--chair">Chair</span>')) fail('Chair badge missing');
    if (!str_contains($html, '<span class="ph-role ph-role--active">Active</span>')) fail('Active badge missing');
    if (substr_count($html, 'class="ph-role ') !== 2) fail('Only chair and active cards may carry a role badge');
    if (!str_contains($html, 'Project 04')) fail('Role fixture card missing');

    echo "template render OK\n";
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodeTest from 'node:test';

// jsdom and postcss come from the ProjectHub toolchain (`npm --prefix nextcloud/projecthub ci`),
// not the root package. Without them every test here is reported as skipped, with that reason.
let JSDOM;
let postcss;
let missing = null;
try {
  ({ JSDOM } = await import('jsdom'));
  postcss = (await import('postcss')).default;
} catch (err) {
  missing = `needs jsdom and postcss (npm --prefix nextcloud/projecthub ci): ${err.code || err.message}`;
}
const test = (name, fn) => (missing ? nodeTest(name, { skip: missing }, fn) : nodeTest(name, fn));

const js = fs.readFileSync(new URL('../js/projecthub-widgets.js', import.meta.url), 'utf8');
// The landing loads projecthub.css then projecthub-landing.css (HomeController::index); Collectives only the first.
const baseCss = fs.readFileSync(new URL('../css/projecthub.css', import.meta.url), 'utf8');
const landingCss = fs.readFileSync(new URL('../css/projecthub-landing.css', import.meta.url), 'utf8');
const css = `${baseCss}\n${landingCss}`;
const template = fs.readFileSync(new URL('../templates/main.php', import.meta.url), 'utf8');
const controller = fs.readFileSync(new URL('../lib/Controller/HomeController.php', import.meta.url), 'utf8');
const routes = fs.readFileSync(new URL('../appinfo/routes.php', import.meta.url), 'utf8');
const listener = fs.readFileSync(new URL('../lib/Listeners/LoadAssetsListener.php', import.meta.url), 'utf8');
const tokens = fs.readFileSync(new URL('../css/tokens.css', import.meta.url), 'utf8');
const talkCss = fs.readFileSync(new URL('../css/talk.css', import.meta.url), 'utf8');
const talkJs = fs.readFileSync(new URL('../js/projecthub-talk.js', import.meta.url), 'utf8');
const globalCss = fs.readFileSync(new URL('../css/global.css', import.meta.url), 'utf8');

function fixture() {
  return `<!doctype html><body>
    <div id="projecthub-app">
      <ul class="ph-cards-dock">
        <li class="ph-card" data-id="8" data-name="admin">
          <button class="ph-pin" aria-pressed="false">📌</button>
          <a class="ph-card-link" href="/cloud/apps/collectives/Admin-8"><span class="ph-name">Admin</span></a>
        </li>
      </ul>
      <section id="ph-directory">
        <ul>
          <li class="ph-card" data-id="8" data-name="admin"><button class="ph-pin" aria-pressed="false">📌</button><span class="ph-name">Admin</span></li>
          <li class="ph-card" data-id="27" data-name="africa hub"><button class="ph-pin" aria-pressed="false">📌</button><span class="ph-name">Africa Hub</span></li>
        </ul>
      </section>
    </div>
  </body>`;
}

async function boot() {
  const dom = new JSDOM(fixture(), {
    url: 'https://example.test/cloud/apps/projecthub/',
    runScripts: 'outside-only',
  });
  const requests = [];
  dom.window.OC = {
    requestToken: 'csrf',
    getRootPath: () => '/cloud',
    getCurrentUser: () => ({ uid: 'tester' }),
    Notification: { showTemporary: () => {} },
  };
  dom.window.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 200 };
  };
  dom.window.eval(js);
  await new Promise(resolve => setTimeout(resolve, 10));
  if (!dom.window.document.querySelector('.ph-pin').hasAttribute('data-ready')) {
    dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { dom, requests };
}

test('repo contains the pinned-only dock, directory and pin route contract', () => {
  assert.match(template, /\$dockCards = array_values\(array_filter\(\$cards, static fn\(array \$c\): bool => !empty\(\$c\['pinned'\]\)\)\)/);
  assert.match(template, /<h2 id="ph-dock-title">Pinned<\/h2>/);
  assert.doesNotMatch(template, /recent/i);
  const defaults = fs.readFileSync(new URL('../lib/Service/GroupAdminPolicy.php', import.meta.url), 'utf8');
  assert.match(defaults, /public const DEFAULT_CATEGORIES = \[\];/);
  for (const heading of ['Regional Hubs', 'Working Groups', 'Admin']) assert.ok(!defaults.includes(`'${heading}'`), heading);
  assert.doesNotMatch(template, /Return to Website/);
  assert.doesNotMatch(template, /keep close/);
  assert.match(template, /class="ph-layout-toggle" role="group"/);
  assert.match(template, /class="ph-directory"/);
  assert.match(routes, /home#setPin/);
  assert.match(controller, /'pinned\.' \. \$id/);
  assert.match(controller, /'lastVisit' =>/);
});

test('landing CSS is its own file: only the landing loads it, right after projecthub.css', () => {
  const index = controller.slice(controller.indexOf('public function index('));
  const base = index.indexOf("Util::addStyle('projecthub', 'projecthub')");
  const landing = index.indexOf("Util::addStyle('projecthub', 'projecthub-landing')");
  assert.ok(base >= 0 && landing > base, 'HomeController::index loads projecthub then projecthub-landing');
  for (const src of [listener, fs.readFileSync(new URL('../lib/Controller/OptionsController.php', import.meta.url), 'utf8')]) {
    assert.doesNotMatch(src, /addStyle\('projecthub', 'projecthub-landing'\)/, 'Collectives and Group options never load the landing sheet');
  }
  // Collectives loads projecthub.css: no landing (#projecthub-app) rule may stay in it, except the
  // shared hub surface (also matches Group options), which must be its last rule so order is unchanged.
  const rules = [];
  postcss.parse(baseCss).walkRules(rule => { rules.push(rule.selectors.join(', ')); });
  const landingOnly = rules.filter(sel => sel.includes('#projecthub-app'));
  assert.deepEqual(landingOnly, [rules.at(-1)]);
  assert.match(rules.at(-1), /^#content\.app-projecthub #app-content, /);
});

test('custom CSS stays scoped to Project Hub and includes responsive/accessibility gates', () => {
  const landingRules = landingCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(landingRules);
  postcss.parse(landingRules).walkRules(rule => {
    for (const part of rule.selectors) {
      assert.match(part.trim(), /^#projecthub-app|^#app-content|^body:has\(#projecthub-app\) #header \.header-title$/);
    }
  });
  assert.match(css, /@media \(max-width: 960px\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /:focus-visible/);
});

test('all groups are always shown, with no show/hide control', async () => {
  const { dom } = await boot();
  const { document } = dom.window;
  assert.equal(document.querySelector('#ph-directory').hidden, false);
  assert.equal(document.querySelector('.ph-directory-toggle'), null);
  assert.doesNotMatch(template, /ph-directory-toggle|View All Groups/);
  assert.doesNotMatch(template, /id="ph-directory"[^>]*\bhidden\b/);
});

test('pin action sends a CSRF-protected JSON request and synchronizes duplicate cards', async () => {
  const { dom, requests } = await boot();
  const pins = dom.window.document.querySelectorAll('.ph-card[data-id="8"] .ph-pin');
  pins[0].click();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/cloud/index.php/apps/projecthub/pin/8');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.requesttoken, 'csrf');
  assert.deepEqual(JSON.parse(requests[0].options.body), { pinned: true });
  assert.deepEqual([...pins].map(pin => pin.getAttribute('aria-pressed')), ['true', 'true']);
});

test('repo contains the links route and tool-card contract', () => {
  assert.match(routes, /home#links/);
  assert.match(routes, /home#activity/);
  assert.match(controller, /public function links\(int \$id\)/);
  assert.match(controller, /public function activity\(int \$id,/);
  // Resource lookup lives in ResourceResolver (ACL, then title), not by name in the controller.
  assert.match(controller, /resolver->resolve\(/);
  assert.doesNotMatch(controller, /function findDeckBoard|function findTalkToken/);
  // The retired second card grid is gone from both the script and the sheet.
  assert.doesNotMatch(js, /projecthub-tool-cards/);
  assert.doesNotMatch(css, /ph-tools--5/);
});

test('Talk pages get only the Talk stylesheet and script', () => {
  assert.match(listener, /\$app === 'collectives'/);
  assert.match(listener, /\$app === 'spreed'/);
  // Code only — the branch's comment names the files it must not load.
  const spreedBranch = listener.slice(listener.indexOf("elseif ($app === 'spreed')")).replace(/^\s*\/\/.*$/gm, '');
  assert.match(spreedBranch, /addStyle\('projecthub', 'talk'\)/);
  assert.match(spreedBranch, /addScript\('projecthub', 'projecthub-talk'\)/);
  assert.doesNotMatch(spreedBranch, /projecthub-widgets|addStyle\('projecthub', 'projecthub'\)/);
  // Talk's extra rules cover system messages and the first-load sidebar motion.
  assert.match(talkCss, /\.wrapper--system[^{]*\{[^}]*display:\s*none/);
  assert.match(talkCss, /\.messages-group__system[^{]*\{[^}]*display:\s*none/);
  assert.match(talkCss, /\.messages-date\[data-ph-empty-day="1"\][^{]*\{[^}]*display:\s*none/);
  assert.match(talkCss, /\.message-main__text\.system-message[^{]*\{[^}]*display:\s*none/);
  assert.doesNotMatch(talkCss.replace(/\/\*[\s\S]*?\*\//g, ''), /app-navigation/);
  assert.match(talkCss, /#content\.app-spreed #app-sidebar-vue\s*\{[^}]*transition:\s*none/);
});

const TALK_LIST = `
  <ul class="scroller__content">
    <li class="messages-date">April 27</li>
    <li class="wrapper wrapper--system"><div class="messages-group__system">created the conversation</div></li>
    <li class="messages-date">July 17</li>
    <li class="wrapper wrapper--system"><div class="messages-group__system">joined the call</div></li>
    <div class="message-unread-marker">Unread messages</div>
    <li class="wrapper incoming"><div class="messages">a real message</div></li>
    <li class="messages-date">September 3</li>
    <li class="wrapper wrapper--system"><div class="messages-group__system">left the call</div></li>
  </ul>`;

async function bootTalk(url, { busDelayMs = 0, body = '<div class="app-navigation"></div>' } = {}) {
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, {
    url,
    runScripts: 'outside-only',
  });
  const calls = [];
  // Payload crosses the JSDOM realm boundary; copy it so deepEqual compares values.
  const bus = { emit: (name, payload) => calls.push([name, JSON.parse(JSON.stringify(payload))]) };
  if (busDelayMs === 0) dom.window._nc_event_bus = bus;
  else setTimeout(() => { dom.window._nc_event_bus = bus; }, busDelayMs);
  dom.window.eval(talkJs);
  return { dom, calls };
}

test('Talk script collapses the conversation list exactly once, waiting for the event bus', async () => {
  const immediate = await bootTalk('https://example.test/cloud/apps/spreed/');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(immediate.calls, [['toggle-navigation', { open: false }]]);

  const late = await bootTalk('https://example.test/cloud/call/769ffdmb', { busDelayMs: 300 });
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.deepEqual(late.calls, [['toggle-navigation', { open: false }]]);

  const elsewhere = await bootTalk('https://example.test/cloud/apps/files/');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(elsewhere.calls, []);
});

test('Talk script marks only the day separators left with no real messages', async () => {
  const { dom } = await bootTalk('https://example.test/cloud/call/abc123', {
    body: `<div class="app-navigation"></div>${TALK_LIST}`,
  });
  await new Promise(resolve => setTimeout(resolve, 80));
  const days = [...dom.window.document.querySelectorAll('.messages-date')];
  assert.deepEqual(
    days.map(d => [d.textContent, d.getAttribute('data-ph-empty-day')]),
    // July 17 keeps its chip: a real message follows it. The other two days
    // hold system rows only, which talk.css hides.
    [['April 27', '1'], ['July 17', null], ['September 3', '1']],
  );

  // A day that gains a message later must get its chip back.
  const july = days[2];
  const real = dom.window.document.createElement('li');
  real.className = 'wrapper incoming';
  july.after(real);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(july.getAttribute('data-ph-empty-day'), null);
});

test('listener preloads the font and loads tokens first', () => {
  assert.match(listener, /addStyle\('projecthub', 'tokens'\);\s*Util::addStyle\('projecthub', 'global'\)/);
  assert.match(listener, /'rel' => 'preload'[\s\S]*Nunito\.woff2/);
});

test('stylesheets: no JS gating classes, no hex outside tokens.css, one breakpoint scale', () => {
  assert.doesNotMatch(css, /ph-collective-mode|ph-projecthub-mode/);
  assert.doesNotMatch(js, /ph-collective-mode|ph-projecthub-mode|setProperty\('display'/);
  for (const [name, sheet] of [['projecthub.css', baseCss], ['projecthub-landing.css', landingCss], ['talk.css', talkCss]]) {
    const stripped = sheet.replace(/\/\*[\s\S]*?\*\//g, '').replace(/#(?:content|projecthub|app-|body|ph-)[\w-]*/g, '');
    assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, `${name} has a hex literal`);
  }
  const widths = new Set([...css.matchAll(/@media \(max-width: (\d+)px\)/g)].map(m => m[1]));
  for (const w of widths) assert.ok(['480', '640', '960'].includes(w), `off-scale breakpoint ${w}`);
  // Dark mode: all three Nextcloud cases are covered.
  assert.match(tokens, /body\[data-theme-dark\]/);
  assert.match(tokens, /@media \(prefers-color-scheme: dark\)\s*\{\s*body\[data-theme-default\]/);
});

test('js source carries none of the retired landing and chrome hooks', () => {
  for (const token of ['ph-tools', 'projecthub-recent-activity', 'projecthub-page-footer', 'hideCollectiveChrome', 'buildGroupsPanel', 'collectives/_api', "setProperty('display'"]) {
    assert.equal(js.includes(token), false, `js still contains ${token}`);
  }
});

test('css has no app-navigation, groups panel, or !important rules', () => {
  assert.doesNotMatch(css, /app-navigation/);
  assert.doesNotMatch(css, /ph-groups-panel/);
  assert.doesNotMatch(css, /!important/);
});

test('pins stay visible without hover', () => {
  const rule = css.match(/#projecthub-app \.ph-pin \{([^}]*)\}/);
  assert.ok(rule, 'base .ph-pin rule present');
  assert.match(rule[1], /opacity:\s*0\.7\b/);
});

test('description and CTA sit inside the card title block, in order', () => {
  const titleAt = template.indexOf('class="ph-card-title"');
  const descAt = template.indexOf('ph-description');
  const ctaAt = template.indexOf('ph-card-cta');
  assert.ok(titleAt !== -1 && descAt !== -1 && ctaAt !== -1);
  assert.ok(titleAt < descAt && descAt < ctaAt);
  assert.ok(ctaAt < template.indexOf('</div>', ctaAt));
  const afterCta = template.slice(template.indexOf('\n', ctaAt) + 1);
  assert.equal(afterCta.trimStart().startsWith('</div>\n            </div>'), true);
});

test('file browser is capped to the editor column and folds size and date on narrow screens', () => {
  const rule = css.match(/#content\.app-collectives #projecthub-file-browser \{([^}]*)\}/);
  assert.ok(rule, 'file browser rule present');
  // Same text column as the title and editor, centred, and never flex-shrunk
  // (a shrunk box clips its last row under overflow:hidden).
  assert.match(rule[1], /width: var\(--text-editor-max-width, min\(80ch, 100%\)\)/);
  assert.match(rule[1], /margin: [^;]*auto/);
  assert.match(rule[1], /flex: none/);
  assert.match(rule[1], /box-sizing: border-box/);
  assert.match(css, /@media \(max-width: 640px\)\s*\{[^@]*#content\.app-collectives :is\(\.phfb-size, \.phfb-date\)\s*\{\s*display:\s*none/);
});

test('tokens: dark chrome variables cover explicit dark and system dark', () => {
  assert.ok(tokens.split('--color-background-plain: var(--ph-color-bg)').length - 1 >= 2);
  assert.ok(tokens.split('--image-background: none').length - 1 >= 2);
  assert.ok(tokens.includes('html:has(> body[data-theme-dark])'));
  assert.ok(tokens.includes('html:has(> body[data-theme-default])'));
});

test('project home paints its own background on the container NC renders', () => {
  assert.match(globalCss, /#content\.app-projecthub #app-content\s*\{[^}]*background: var\(--ph-color-bg/);
});

test('app icons use the keywords white (header, inverted by NC) and black (dark variant)', async () => {
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../img/', import.meta.url);
  const light = readFileSync(new URL('app.svg', dir), 'utf8');
  const dark = readFileSync(new URL('app-dark.svg', dir), 'utf8');
  assert.ok(light.includes('stroke="white"') && !/currentColor|#[0-9a-f]{3,6}/i.test(light));
  assert.ok(dark.includes('stroke="black"') && !/currentColor|#[0-9a-f]{3,6}/i.test(dark));
});

test('the navigation icon is a cache-safe copy of app.svg', async () => {
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../', import.meta.url);
  const info = readFileSync(new URL('appinfo/info.xml', dir), 'utf8');
  const icon = info.match(/<navigation>[\s\S]*?<icon>([^<]+)<\/icon>/)[1];
  assert.notEqual(icon, 'app.svg');
  assert.equal(readFileSync(new URL('img/' + icon, dir), 'utf8'), readFileSync(new URL('img/app.svg', dir), 'utf8'));
});

test('global.css scopes the Deck stack title rule to the Deck app', () => {
  assert.ok(globalCss.includes('#content.app-deck .stack__header h3.stack__title'));
});

test('Docs & Files page mounts the file browser after the title bar and hides the editor', async () => {
  const dom = new JSDOM(
    `<!doctype html><body><div id="app-content-vue">
       <div class="page-title-container"><h2 class="page-title"></h2></div>
       <div class="text-editor__wrapper"><div class="ProseMirror"></div></div>
     </div></body>`,
    {
      url: 'https://example.test/cloud/apps/collectives/Podcast-Working-Group-5/Docs%20%26%20Files',
      runScripts: 'outside-only',
    },
  );
  dom.window.OC = { requestToken: 'csrf', getRootPath: () => '/cloud', getCurrentUser: () => ({ uid: 'tester' }) };
  dom.window.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ocs: { data: { collectives: [{ id: 5, name: 'Podcast Working Group' }] } } }),
    text: async () => '',
  });
  dom.window.eval(js);
  // initCollectives schedules its first pass 2000ms out.
  await new Promise(resolve => setTimeout(resolve, 2300));
  const doc = dom.window.document;
  const browser = doc.getElementById('projecthub-file-browser');
  assert.ok(browser, 'file browser mounted');
  assert.equal(doc.querySelector('.page-title-container').nextElementSibling, browser);
  assert.equal(doc.querySelector('.text-editor__wrapper').getAttribute('data-ph-hide'), '1');
});

/* ── Restoration lane ── */

test('restored Collectives rules exist, scoped to #content.app-collectives, no !important', () => {
  const must = [
    '.landing-page-widgets',
    '.members-widget, .recent-pages-widget',
    '.recent-pages-widget-pages',
    '.page-title-container > .page-title-icon',
    '.button-emoji-page',
    '[aria-label*="Collective" i]',
    'a[href*="apps/files/files/?dir=/.Collectives"]',
    '.text-editor__main .ProseMirror',
  ];
  for (const m of must) assert.ok(css.includes(m), `missing ${m}`);
  assert.ok(css.includes('overflow-x: auto'), 'recent pages scroll row');
  assert.ok(css.includes('max-width: var(--ph-editor-max-width)'));
  assert.ok(tokens.includes('--ph-editor-max-width: 900px'));
  assert.ok(!css.includes('!important'));
});

test('widget-heading is the full primary pill', () => {
  const rule = css.slice(css.indexOf('#content.app-collectives .widget-heading {'));
  const body = rule.slice(0, rule.indexOf('}'));
  for (const d of ['min-height: 34px', 'border-radius: var(--ph-radius-pill)', 'font-size: var(--ph-text-xl)', 'font-weight: 800']) {
    assert.ok(body.includes(d), d);
  }
});

test('header logo is inverted in all three dark cases and html has a light background', () => {
  assert.match(tokens, /body\[data-theme-dark\] #header #nextcloud \.logo/);
  assert.match(tokens, /body\[data-theme-dark-highcontrast\] #header #nextcloud \.logo/);
  assert.match(tokens, /body\[data-theme-default\] #header #nextcloud \.logo/);
  assert.match(tokens, /html:has\(> body\[data-themes\]\) \{[^}]*background-color: var\(--color-background-plain\)/);
});

function collectivesDom(url) {
  const dom = new JSDOM(
    `<!doctype html><body><nav class="app-navigation"><button class="app-navigation-toggle"></button></nav>
     <div id="app-content-vue"></div></body>`,
    { url, runScripts: 'outside-only' },
  );
  const emits = [];
  dom.window._nc_event_bus = { emit: (name, payload) => emits.push([name, payload.open]) };
  dom.window.OC = { requestToken: 'x', getRootPath: () => '/cloud', getCurrentUser: () => ({ uid: 't' }) };
  dom.window.fetch = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' });
  return { dom, emits };
}

test('Collectives page tree collapses on load, and not after the user opens it', async () => {
  const { dom, emits } = collectivesDom('https://example.test/cloud/apps/collectives/Foo-5');
  dom.window.eval(js);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(emits, [['toggle-navigation', false]]);
  dom.window.document.querySelector('.app-navigation-toggle').click();
  dom.window.history.pushState({}, '', '/cloud/apps/collectives/Foo-5/Bar');
  dom.window.document.body.appendChild(dom.window.document.createElement('div'));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(emits.length, 1, 'manual open is respected after a route change');
});

test('Talk collapses on /call/<token> deep links only once', async () => {
  const dom = new JSDOM(
    '<!doctype html><body><div class="app-navigation"></div></body>',
    { url: 'https://example.test/cloud/call/abc123', runScripts: 'outside-only' },
  );
  const emits = [];
  dom.window._nc_event_bus = { emit: (n, p) => emits.push([n, p.open]) };
  dom.window.eval(talkJs);
  await new Promise(r => setTimeout(r, 1500));
  assert.deepEqual(emits, [['toggle-navigation', false]]);
});

test('Talk collapse is independent of the number of rooms (no per-room code)', () => {
  const code = talkJs.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/conversation|list-item/.test(code));
});

test('file browser renders a sized skeleton in the first frame', () => {
  assert.ok(js.includes('function skeletonHtml'));
  assert.ok(css.includes('.phfb-skel-row'));
  assert.ok(!js.includes('Loading…</div>'));
});

/* ── Backfilled Docs & Files pages ── */

function docsDom(url, { propfindStatus = 207, titleText = '' } = {}) {
  const dom = new JSDOM(
    `<!doctype html><body><div id="app-content-vue">
       <div class="page-title-container"><h2 class="page-title">${titleText}</h2></div>
       <div class="text-editor__wrapper"><div class="ProseMirror"><p>Template placeholder text</p></div></div>
     </div></body>`,
    { url, runScripts: 'outside-only' },
  );
  dom.window.OC = { requestToken: 'csrf', getRootPath: () => '/cloud', getCurrentUser: () => ({ uid: 'tester' }) };
  dom.window.fetch = async (u, opts) => {
    if (opts && opts.method === 'PROPFIND') {
      return { ok: propfindStatus < 300, status: propfindStatus, text: async () => (propfindStatus < 300 ? '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/x/</d:href></d:response></d:multistatus>' : '') };
    }
    return { ok: true, status: 200, json: async () => ({ ocs: { data: { collectives: [{ id: 54, name: 'Brasil Hub' }] } } }), text: async () => '' };
  };
  return dom;
}

test('mounts on an importer-slug page (Docs-Files-<id>) with no embedded link in the body', async () => {
  const dom = docsDom('https://example.test/cloud/apps/collectives/Brasil-Hub-54/Docs-Files-26245', { titleText: 'Docs & Files' });
  dom.window.eval(js);
  await new Promise(r => setTimeout(r, 300));
  const doc = dom.window.document;
  const browser = doc.getElementById('projecthub-file-browser');
  assert.ok(browser, 'mounted');
  assert.ok(!doc.body.innerHTML.includes('dir=/.Collectives'), 'fixture has no embedded link');
  assert.equal(doc.querySelector('.text-editor__wrapper').getAttribute('data-ph-hide'), '1');
});

test('does not mount on an unrelated page', async () => {
  const dom = docsDom('https://example.test/cloud/apps/collectives/Brasil-Hub-54/Meeting-Notes-99', { titleText: 'Meeting notes' });
  dom.window.eval(js);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(dom.window.document.getElementById('projecthub-file-browser'), null);
});

test('shows a designed "No shared folder yet" state when the folder 404s', async () => {
  const dom = docsDom('https://example.test/cloud/apps/collectives/Brasil-Hub-54/Docs-Files-26245', { propfindStatus: 404, titleText: 'Docs & Files' });
  dom.window.eval(js);
  await new Promise(r => setTimeout(r, 300));
  const b = dom.window.document.getElementById('projecthub-file-browser');
  assert.ok(b.querySelector('.phfb-nofolder'));
  assert.match(b.textContent, /No shared folder yet/);
});

test('re-mounts when the page re-renders and drops the widget (viewport resize)', async () => {
  const dom = docsDom('https://example.test/cloud/apps/collectives/Brasil-Hub-54/Docs-Files-26245', { titleText: 'Docs & Files' });
  dom.window.eval(js);
  await new Promise(r => setTimeout(r, 300));
  const doc = dom.window.document;
  doc.getElementById('projecthub-file-browser').remove();
  doc.body.appendChild(doc.createElement('div')); // any DOM churn
  await new Promise(r => setTimeout(r, 700));
  assert.ok(doc.getElementById('projecthub-file-browser'), 'widget restored');
});

test('title bar keeps its inline padding (back arrow room) and the no-folder state has CSS', () => {
  const rule = css.match(/#content\.app-collectives \.page-title-container \{([^}]*)\}/)[1];
  assert.ok(!/padding:\s/.test(rule.replace(/padding-block[^;]*;/, '')));
  assert.ok(rule.includes('padding-block'));
  assert.ok(css.includes('.phfb-nofolder'));
});

test('home cards: no kind label above the name; a red Private label under private groups only', () => {
  assert.doesNotMatch(template, /ph-type/);
  assert.doesNotMatch(controller, /projectType/);
  const name = template.indexOf('class="ph-name"');
  const priv = template.indexOf('class="ph-private"');
  assert.ok(name > 0 && priv > name, 'Private sits under the name');
  assert.match(template, /if \(\$c\['private'\]\) \{ \?>\s*<span class="ph-private">Private<\/span>/);
  assert.match(controller, /'private_projects'/);
  assert.match(css, /\.ph-private \{[^}]*color: var\(--ph-color-private\)[^}]*text-transform: uppercase/s);
});

test('lead_projects come first in their category, ahead of the per-user order', () => {
  assert.match(controller, /'lead_projects'/);
  const sort = controller.slice(controller.indexOf('usort($cards'));
  assert.ok(sort.indexOf("['lead']") > 0 && sort.indexOf("['lead']") < sort.indexOf("['pinned']"), 'lead sorts before pinned');
});

test('home heading invites joining, and Pinned sits inside the header above its rule', () => {
  assert.match(template, /<h1>Join Our Working Groups Below<\/h1>/);
  const header = template.slice(template.indexOf('<header class="ph-header">'), template.indexOf('</header>'));
  assert.ok(header.includes('class="ph-dock"'), 'dock is inside the header, above its bottom border');
  assert.ok(template.indexOf('class="ph-dock"') < template.indexOf('id="ph-directory"'));
});

test('home: admin-only Manage Groups button and a dismissible first-visit notifications prompt', () => {
  assert.match(template, /if \(\(\$_\['manageUrl'\] \?\? ''\) !== ''\) \{ \?>\s*<a class="ph-options-link ph-manage-link"[\s\S]*?>Manage Groups<\/a>/);
  assert.match(controller, /'manageUrl' => \$this->groupAdmin->isAdmin\(\$this->userId\)/);
  assert.match(template, /if \(!empty\(\$_\['showNotifyIntro'\]\)\)/);
  assert.match(template, /data-ph-intro-dismiss/);
  assert.match(js, /\/intro\/notifications/);
  assert.match(routes, /home#dismissNotifyIntro/);
  assert.ok(template.indexOf('id="ph-notify-intro"') < template.indexOf('<header class="ph-header">'));
});

test('home: the first-visit prompt renders HomeController copy, escaped, with the v1 text as fallback', () => {
  const intro = template.slice(template.indexOf('id="ph-notify-intro"'), template.indexOf('id="ph-calendar"'));
  assert.match(template, /\$_\['notifyIntro'\] \?\? null/);
  for (const [key, fallback] of [
    ['title', 'Choose how your groups notify you'],
    ['body', 'Every group sends you all of its activity until you change it.'],
    ['primary', 'Set notifications'],
    ['dismiss', 'Not now'],
  ]) {
    assert.match(intro, new RegExp(`p\\(\\$introText\\('${key}', '[^']*${fallback}`), key);
  }
  // Every dynamic value goes through p(); no raw echo of the copy.
  assert.doesNotMatch(intro, /echo|print_unescaped/);
  // Markup and classes are unchanged.
  for (const cls of ['ph-intro-text', 'ph-intro-actions', 'ph-intro-primary', 'ph-intro-dismiss', 'id="ph-intro-title"']) {
    assert.ok(intro.includes(cls), cls);
  }
});

test('Group options and Manage groups never list archived groups', () => {
  const opts = fs.readFileSync(new URL('../lib/Service/GroupOptionsService.php', import.meta.url), 'utf8');
  assert.match(opts, /if \(in_array\(\$id, \$archived, true\)\) \{\s*continue;/);
  const oc = fs.readFileSync(new URL('../lib/Controller/OptionsController.php', import.meta.url), 'utf8');
  const gc = fs.readFileSync(new URL('../lib/Controller/GroupAdminController.php', import.meta.url), 'utf8');
  assert.match(oc, /listVisibleGroups/);
  assert.match(gc, /listVisibleGroups/);
});

test('talk-calendars tells Talk which calendars are archived groups\' (hidden) and which is this room\'s group', () => {
  assert.match(routes, /context#talkCalendars', 'url' => '\/api\/talk-calendars'/);
  const svc = fs.readFileSync(new URL('../lib/Service/ContextService.php', import.meta.url), 'utf8');
  assert.match(svc, /public function talkCalendars\(string \$uid, string \$token\): array/);
  assert.match(svc, /'archived_projects'/);
  assert.match(svc, /\['archived' => array_values\(array_unique\(\$archived\)\), 'project' => \$project, 'projectId' => \$projectId, 'active' => \$active\]/);
  // Set Up a Meeting's "All Active Members": chairs + active members of this room's group, null elsewhere.
  assert.match(svc, /\$group = \$this->members->groupFor\(\$projectId\);/);
  assert.match(svc, /chairsAndActive\(\$group\)/);
  assert.doesNotMatch(svc, /visibleParticipants|PHP_INT_MAX/);
});

test('home puts the member-portal calendar above the group list and fails soft', () => {
  assert.ok(template.indexOf('id="ph-calendar"') > template.indexOf('ph-intro'));
  assert.ok(template.indexOf('id="ph-calendar"') < template.indexOf('<header class="ph-header">'));
  assert.match(template, /<section class="ph-calendar-section" id="ph-calendar"/);
  assert.match(js, /fetchPortal\('\/api\/member\/calendar'/);
  assert.match(js, /credentials: 'include'/);
  assert.doesNotMatch(js, /America\/New_York/); // local time, same as the portal calendar
  // 401 means "access cookie expired" (15m TTL), not "signed out": refresh silently, retry once, only then prompt.
  assert.match(js, /fetch\('\/api\/auth\/refresh-token', \{\s*method: 'POST'/);
  assert.match(js, /refreshPortalSession\(\)\.then\(function\(ok\) \{ return ok \? fetch\(url, opts\) : r; \}\)/);
  assert.match(js, /Sign in again to see upcoming meetings/);
  assert.doesNotMatch(js, /a\.href = '\/member'/); // /member is the portal home, not a way back to this page
  assert.match(js, /commons_sso_return=' \+ encodeURIComponent\(here\)/);
  assert.match(js, /a\.href = '\/login\?resume=sso'/);
  assert.match(template, /<h2 class="ph-cal-label" id="ph-calendar-title">Calendar<\/h2>/);
  assert.ok(template.indexOf('id="ph-calendar-title"') < template.indexOf('<div class="ph-calendar">'), 'title sits outside the calendar card');
  assert.doesNotMatch(template, /ph-cal-intro|Join us at our regular meetings and events/);
  assert.match(css, /#projecthub-app \.ph-header h1,\s*#projecthub-app \.ph-cal-label\s*\{[^}]*font-family: var\(--ph-font-display\);[^}]*font-size: var\(--ph-text-2xl\);[^}]*font-weight: 800;[^}]*letter-spacing: -0\.035em;/s);
  assert.match(css, /#projecthub-app \.ph-header h1,\s*#projecthub-app \.ph-cal-label \{ font-size: var\(--ph-text-xl\); \}/);
  assert.match(template, /Upcoming Meetings<\/h3>/);
  assert.ok(template.indexOf('data-ph-cal-month') < template.indexOf('data-ph-cal-body'), 'month grid is the left column');
  assert.doesNotMatch(template, /Member portal calendar/);
  assert.match(js, /function monthWeeks\(/);
  // Wording copied from the portal's BasecampCalendar / MemberPortal.
  for (const phrase of ['Scroll by Month', 'Submit an Event', 'Previous month', 'Next month', 'Calendar month',
    'Loading meetings from Basecamp', 'No meetings scheduled in this window.', 'Refresh from Basecamp', 'Back to day', 'Participants', 'Event link']) {
    assert.ok((js + template).includes(phrase), `missing portal wording: ${phrase}`);
  }
  assert.match(js, /\/member\/submit-event/);
  assert.match(js, /' more'/);
  assert.match(js, /Could not load the meeting calendar\./); // soft failure: an alert inside the card, never a thrown error
});

test('featured groups (app config featured_projects) sit centred above the list and leave their category', () => {
  const controller = fs.readFileSync(new URL('../lib/Controller/HomeController.php', import.meta.url), 'utf8');
  assert.match(controller, /getAppValue\('projecthub', 'featured_projects', ''\)/);
  assert.match(controller, /'featured' => /);
  assert.match(template, /foreach \(\$listedCards as \$c\)/, 'categories are built from non-featured cards only');
  assert.ok(template.indexOf('class="ph-featured"') < template.indexOf('class="ph-dock"'), 'featured row comes before Pinned');
  assert.match(css, /\.ph-cards-featured \{ display: flex; flex-wrap: wrap; justify-content: center; \}/);
});

test('talk-calendars: no active list (Talk offers everyone) when the group has no proj group or nobody active', () => {
  const svc = fs.readFileSync(new URL('../lib/Service/ContextService.php', import.meta.url), 'utf8');
  // An empty list made Set Up a Meeting default to inviting no one (All Members, 2026-12-08).
  // Decided WITHOUT the global admins (active everywhere), else every group looks active and invites only them.
  assert.match(svc, /if \(\$group !== null && \$this->members->chairsAndActive\(\$group, false\) !== \[\]\) \{/);
  assert.match(svc, /\$active = array_column\(\$this->members->chairsAndActive\(\$group\), 'uid'\);/);
});

test('global admins count as active in every project ', () => {
  const ms = fs.readFileSync(new URL('../lib/Service/MembersService.php', import.meta.url), 'utf8');
  const board = fs.readFileSync(new URL('../lib/Service/BoardService.php', import.meta.url), 'utf8');
  const contacts = fs.readFileSync(new URL('../lib/Service/ActiveContactsService.php', import.meta.url), 'utf8');
  const home = fs.readFileSync(new URL('../lib/Controller/HomeController.php', import.meta.url), 'utf8');
  assert.match(ms, /public static function globalAdminRows\(IGroupManager \$groups\): array/);
  assert.match(ms, /foreach \(GlobalAdmins::groups\(\) as \$gid\)/);
  // meeting invites + event notices
  assert.match(ms, /public function chairsAndActive\(\?string \$projGroup, bool \$withGlobalAdmins = true\): array/);
  // group page Active row
  assert.match(ms, /Global admins are active everywhere/);
  // board "All Active Members" and the Active-members contact books
  assert.match(board, /MembersService::globalAdminRows\(\$this->groups\)/);
  assert.match(contacts, /MembersService::globalAdminRows\(\$this->groups\)/);
  // home card badge
  assert.match(home, /if \(\$active !== null && GlobalAdmins::isMember\(\$viewerGroups\)\) \{\s*return 'active';/);
});

test('resolver: a project whose only group is the admin group (Basecamp Backup) claims resources by name only', () => {
  const rr = fs.readFileSync(new URL('../lib/Service/ResourceResolver.php', import.meta.url), 'utf8');
  assert.match(rr, /public static function adminGroupsOnly\(array \$groups\): bool \{\s*return \$groups !== \[\] && array_diff\(\$groups, GlobalAdmins::groups\(\)\) === \[\];/);
  // Talk room, Deck board and calendar: the group-based pick requires a name match for such projects.
  assert.equal((rr.match(/'id', self::adminGroupsOnly\(\$groups\)\)/g) || []).length, 3);
});

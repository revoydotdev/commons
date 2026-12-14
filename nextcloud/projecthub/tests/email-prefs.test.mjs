// Email preferences (docs/plans/project-notifications-spec.md §2): the pure PHP policy runs
// under php (or docker php:8.3-cli-alpine) and is checked against an independent oracle written
// from the spec here; skipped when neither php nor the image exists. Wiring checks are static.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const HARNESS = 'tests/php/email-prefs-harness.php';

function runPhp() {
  let r = spawnSync('php', [HARNESS], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', HARNESS], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

// ---- Oracle, straight from spec §2.3–2.5 ----
const LEVELS = ['off', 'mentions', 'digest', 'immediate'];
const rank = (l) => LEVELS.indexOf(l);
const FLOOR = { admin: 'off', chair: 'digest', active: 'digest', observer: 'off', none: 'off' };
function defaultFor(tier, channel, base) {
  if (tier === 'chair' || tier === 'active') return 'immediate';
  if (tier === 'observer') return 'digest';
  // Admins: every Board post immediately; other channels as their own tier there, observer if none.
  // Global admins are active everywhere (owner, 2026-12-08): every channel immediate.
  if (tier === 'admin') return 'immediate';
  return 'off';
}
function oracle(tier, base, override, globalOff, channel) {
  if (globalOff || tier === 'none') return 'off';
  const chosen = LEVELS.includes(override) ? override : defaultFor(tier, channel, base);
  return rank(chosen) >= rank(FLOOR[tier]) ? chosen : FLOOR[tier];
}

test('contract: EmailLevelProvider constants and the level order', opts, () => {
  assert.deepEqual(out.interfaceConsts, ['immediate', 'digest', 'off']);
  assert.deepEqual(out.levels, LEVELS);
  assert.deepEqual(out.tiers, ['admin', 'chair', 'active', 'observer', 'none']);
});

test('policy table: every tier x override x global x channel matches the spec', opts, () => {
  // 4 non-admin tiers x 6 overrides x 2 global x 5 channels, plus admin x 4 base tiers x the same.
  assert.equal(out.table.length, (4 + 4) * 6 * 2 * 5);
  const seen = new Set();
  for (const [tier, base, override, globalOff, channel, got] of out.table) {
    assert.equal(got, oracle(tier, base, override, globalOff, channel), JSON.stringify({ tier, base, override, globalOff, channel }));
    seen.add(`${tier}|${base}|${override}|${globalOff}|${channel}`);
  }
  assert.equal(seen.size, out.table.length);
});

test('global off beats everything, floors included', opts, () => {
  for (const [tier, , , globalOff, , got] of out.table) if (globalOff) assert.equal(got, 'off', tier);
});

test('floors, defaults and the levels each tier may pick', opts, () => {
  assert.deepEqual(out.floors, FLOOR);
  assert.deepEqual(out.defaults, { admin: 'immediate', chair: 'immediate', active: 'immediate', observer: 'digest', none: 'off' });
  assert.deepEqual(out.allowed.active, ['digest', 'immediate']);
  assert.deepEqual(out.allowed.chair, ['digest', 'immediate']);
  assert.deepEqual(out.allowed.observer, LEVELS);
  assert.deepEqual(out.allowed.admin, LEVELS);
  assert.deepEqual(out.allowed.none, []);
});

test('promotion clamps a stored No email to the daily summary; demotion unclamps it', opts, () => {
  assert.deepEqual(out.promoteOff, [
    { tier: 'observer', level: 'off', source: 'choice' },
    { tier: 'active', level: 'digest', source: 'clamped' },
    { tier: 'observer', level: 'off', source: 'choice' },
  ]);
  assert.deepEqual(out.promoteMentions.map((s) => [s.level, s.source]), [
    ['mentions', 'choice'], ['digest', 'clamped'], ['digest', 'clamped'], ['mentions', 'choice'],
  ]);
});

test('with no stored choice the default follows the tier both ways', opts, () => {
  assert.deepEqual(out.promoteNone.map((s) => [s.level, s.source]), [['digest', 'default'], ['immediate', 'default'], ['digest', 'default']]);
});

test('an explicit Every update chosen while active is kept after stepping back; removal silences', opts, () => {
  assert.deepEqual(out.activeImmediateDemoted.map((s) => s.level), ['immediate', 'immediate']);
  assert.deepEqual(out.removed.map((s) => s.level), ['immediate', 'off']);
});

test('describe gives the UI the effective level, the hint source and the allowed levels', opts, () => {
  const d = out.describe;
  assert.deepEqual(d.activeClamped, { level: 'digest', default: 'immediate', floor: 'digest', source: 'clamped', override: 'off', allowed: ['digest', 'immediate'], tier: 'active' });
  assert.equal(d.observerDefault.level, 'digest');
  assert.equal(d.observerDefault.source, 'default');
  assert.equal(d.adminGlobalOff.level, 'off');
  assert.equal(d.none.level, 'off');
  assert.deepEqual(d.none.allowed, []);
  assert.equal(d.bogusTier.tier, 'none');
  assert.equal(d.bogusTier.level, 'off');
});

test('parsing stored values: unknown levels are no override; global off only when explicit; personal_now on by default', opts, () => {
  assert.deepEqual(out.parseLevel, [null, null, 'digest', null, 'off']);
  assert.deepEqual(out.globalOff, [false, false, false, true, false]);
  assert.deepEqual(out.personalNow, [true, true, true, false, true]);
});

test('validation: email level or default, strict types; floor check; person-wide settings', opts, () => {
  assert.deepEqual(out.validateLevel, [[null, null], ['digest', null], ['default', null], [null, 'invalid_email'], [null, 'invalid_email'], [null, 'invalid_email']]);
  assert.deepEqual(out.belowFloor, [true, true, false, true, false, false]);
  const v = out.validateSettings;
  assert.deepEqual(v[0], [[], null]);
  assert.deepEqual(v[1], [{ global: 'off', personalNow: false }, null]);
  assert.equal(v[2][1], 'invalid_global');
  assert.equal(v[3][1], 'invalid_personal_now');
  assert.deepEqual(v[4], [{ nativeMail: 'off' }, null]);
  assert.equal(v[5][1], 'invalid_native_mail');
});

test('rollout: email_mode gates the UI (pilot uids at dryrun/pilot) and intro v2 (on only)', opts, () => {
  assert.deepEqual(out.mode, ['off', 'on', 'pilot', 'off']);
  assert.deepEqual(out.uiEnabled, [false, true, true, false, false, false]);
  assert.deepEqual(out.uidList, ['admin2', 'admin1', 'admin3']);
  // no groups; v1 unseen; v1 seen; pilot keeps v1; on shows v2 even after v1 was dismissed; v2 seen; v2 seen.
  assert.deepEqual(out.intro, [0, 1, 0, 1, 2, 0, 0]);
});

test('tier resolver: project group required; chair needs active; admin keeps its base tier', opts, () => {
  const r = out.resolver;
  assert.deepEqual(r.chair, { tier: 'chair', baseTier: 'chair' });
  assert.deepEqual(r.chairNotActive, { tier: 'observer', baseTier: 'observer' });
  assert.deepEqual(r.active, { tier: 'active', baseTier: 'active' });
  assert.deepEqual(r.activeRemoved, { tier: 'none', baseTier: 'none' });
  assert.deepEqual(r.observer, { tier: 'observer', baseTier: 'observer' });
  assert.deepEqual(r.otherProject, { tier: 'none', baseTier: 'none' });
  assert.deepEqual(r.noProjGroup, { tier: 'none', baseTier: 'none' });
  assert.deepEqual(r.superadminActive, { tier: 'admin', baseTier: 'active' });
  assert.deepEqual(r.superadminElsewhere, { tier: 'admin', baseTier: 'none' });
  assert.deepEqual(r.ncAdmin, { tier: 'admin', baseTier: 'observer' });
});

test('native mail guard: armed only for a real batch time (not 0 = off, not 5 = admin default)', opts, () => {
  assert.deepEqual(out.armed, [false, false, false, true, true, true]);
});

// ---- Static wiring ----

test('EmailLevelProvider is the agreed contract and EmailPreferenceService implements it', () => {
  const i = read('lib/Service/EmailLevelProvider.php');
  assert.match(i, /interface EmailLevelProvider \{/);
  assert.match(i, /public function effective\(string \$uid, int \$collectiveId\): string;/);
  assert.match(i, /public function globalOff\(string \$uid\): bool;/);
  const s = read('lib/Service/EmailPreferenceService.php');
  assert.match(s, /class EmailPreferenceService implements EmailLevelProvider/);
  assert.match(s, /EmailPreferencePolicy::effective\(/);
  assert.match(s, /tiers->resolve\(\$uid, \$collectiveId\)/);
});

test('policy stays pure: no Nextcloud imports', () => {
  const p = read('lib/Service/EmailPreferencePolicy.php');
  assert.doesNotMatch(p, /^use OCP/m);
  assert.doesNotMatch(p, /\\OC::|Server::get/);
});

test('options API: email changes go through the policy and keep CSRF', () => {
  const c = read('lib/Controller/OptionsController.php');
  assert.match(c, /EmailPreferencePolicy::validateLevel/);
  assert.match(c, /EmailPreferencePolicy::validateSettings/);
  assert.match(c, /provideInitialState\('email'/);
  for (const fn of ['update', 'updateAll']) {
    const at = c.indexOf(`public function ${fn}(`);
    const before = c.slice(c.lastIndexOf('/**', at), at);
    assert.doesNotMatch(before, /NoCSRFRequired/, fn);
  }
  const s = read('lib/Service/GroupOptionsService.php');
  assert.match(s, /belowFloor/);
  assert.match(s, /'below_floor'/);
  assert.match(s, /'clamped'\] = true/);
  assert.match(s, /nativeMail->disarm/);
});

test('intro v2: its own key, set when the page is opened or the prompt dismissed, only once shown', () => {
  const h = read('lib/Controller/HomeController.php');
  assert.match(h, /NOTIFY_INTRO_V2_KEY = 'notify_intro_v2_seen'/);
  assert.match(h, /New: one daily summary instead of separate emails/);
  assert.match(h, /'notifyIntro' => self::NOTIFY_INTRO_COPY/);
  const dismiss = h.slice(h.indexOf('public function dismissNotifyIntro'));
  assert.match(dismiss.slice(0, 600), /NOTIFY_INTRO_V2_KEY/);
  const o = read('lib/Controller/OptionsController.php');
  assert.match(o, /introV2Enabled[\s\S]{0,200}NOTIFY_INTRO_V2_KEY/);
});

test('native mail guard writes through the notifications SettingsMapper, never by SQL', () => {
  const g = read('lib/Service/NativeMailGuard.php');
  assert.match(g, /setBatchSettingForUser\(\$mapper->getSettingsByUser\(\$uid\), self::BATCH_OFF\)/);
  assert.doesNotMatch(g, /->update\('notifications_settings'|UPDATE /i);
});

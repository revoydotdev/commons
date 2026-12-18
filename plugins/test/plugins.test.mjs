/**
 * Plugin contract tests for the NocoDB, Nextcloud, and mail integrations.
 * @license AGPL-3.0-or-later
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNocodbPlugin } from '../nocodb/plugin.mjs';
import { createNextcloudPlugin } from '../nextcloud/plugin.mjs';
import { createMailPlugin } from '../mail/plugin.mjs';

test('nocodb plugin exposes v1 contract and CE-only metadata', () => {
  const plugin = createNocodbPlugin();
  assert.equal(plugin.id, 'nocodb');
  assert.equal(plugin.contractVersion, 2);
  assert.deepEqual(plugin.capabilities, ['cap-nocodb-read', 'cap-nocodb-edit']);
  assert.ok(Array.isArray(plugin.versionPins));
  assert.equal(plugin.versionPins[0].provider, 'nocodb');
  for (const method of [
    'onUserProvisioned',
    'onAccessChanged',
    'reconcile',
    'repair',
    'health',
  ]) {
    assert.equal(typeof plugin[method], 'function');
  }
});

test('nocodb reconcile detects missing, mismatched, and extra org roles', () => {
  const plugin = createNocodbPlugin();
  const context = {
    intended: [
      { email: 'alice@example.org', capabilities: ['cap-nocodb-edit'] },
      { email: 'bob@example.org', capabilities: ['cap-nocodb-read'] },
      { email: 'carol@example.org', capabilities: ['cap-nocodb-edit'] },
      { email: 'erin@example.org', capabilities: [] },
    ],
    observed: [
      { email: 'alice@example.org', role: 'viewer' },
      { email: 'bob@example.org', role: 'viewer' },
      { email: 'dave@example.org', role: 'editor' },
      { email: 'erin@example.org', role: 'viewer' },
    ],
  };

  const report = plugin.reconcile(context);
  assert.equal(report.pluginId, 'nocodb');
  assert.equal(report.status, 'drift');
  assert.equal(report.inSync, false);
  assert.equal(report.driftCount, 4);
  const byId = new Map(report.items.map((item) => [item.id, item]));
  assert.equal(byId.get('nocodb:role:alice@example.org').kind, 'mismatched');
  assert.equal(byId.get('nocodb:role:alice@example.org').expected, 'editor');
  assert.equal(byId.get('nocodb:role:alice@example.org').actual, 'viewer');
  assert.equal(byId.get('nocodb:role:carol@example.org').kind, 'missing');
  assert.equal(byId.get('nocodb:role:erin@example.org').kind, 'extra');
  assert.equal(byId.get('nocodb:role:dave@example.org').kind, 'extra');

  const repair = plugin.repair(context, report);
  assert.equal(repair.pluginId, 'nocodb');
  assert.equal(repair.repaired.length, 4);
  assert.equal(repair.effects.length, 4);
  const assign = repair.effects.find(
    (effect) => effect.type === 'nocodb.role.assign' && effect.payload.email === 'alice@example.org',
  );
  assert.ok(assign);
  assert.equal(assign.payload.role, 'editor');
  const remove = repair.effects.find(
    (effect) => effect.type === 'nocodb.role.remove' && effect.payload.email === 'dave@example.org',
  );
  assert.ok(remove);
  assert.equal(remove.payload.destructive, false);
  assert.ok(Array.isArray(repair.effects));
  assert.equal(repair.effects.effects, repair.effects);
});

test('nocodb reconcile is clean when roles match intended capabilities', () => {
  const plugin = createNocodbPlugin();
  const report = plugin.reconcile({
    intended: [
      { email: 'alice@example.org', capabilities: ['cap-nocodb-edit'] },
      { email: 'bob@example.org', capabilities: ['cap-nocodb-read'] },
    ],
    observed: [
      { email: 'alice@example.org', role: 'editor' },
      { email: 'bob@example.org', role: 'viewer' },
    ],
  });
  assert.equal(report.status, 'clean');
  assert.equal(report.driftCount, 0);
  assert.equal(report.items.length, 0);

  const repair = plugin.repair({}, report);
  assert.deepEqual(repair.repaired, []);
  assert.deepEqual(repair.failed, []);
  assert.equal(repair.effects.length, 0);
});

test('nocodb provisioning and access changes emit durable effect descriptors', () => {
  const plugin = createNocodbPlugin({ workspaceId: 'ws-demo' });
  const member = {
    id: 'member-1',
    username: 'alice',
    email: 'alice@example.org',
    displayName: 'Alice',
    groups: ['org-members', 'cap-nocodb-edit'],
    capabilities: ['cap-nocodb-edit'],
  };
  const provision = plugin.onUserProvisioned({}, member);
  assert.ok(Array.isArray(provision));
  assert.equal(provision.length, 1);
  assert.equal(provision[0].type, 'nocodb.user.provision');
  assert.equal(provision[0].payload.role, 'editor');
  assert.ok(provision[0].idempotencyKey);

  const grant = plugin.onAccessChanged(
    {},
    {
      memberId: 'alice@example.org',
      change: 'granted',
      groups: ['cap-nocodb-read'],
      capabilities: ['cap-nocodb-read'],
    },
  );
  assert.equal(grant[0].type, 'nocodb.access.sync');
  assert.equal(grant[0].payload.role, 'viewer');

  const revoke = plugin.onAccessChanged(
    {},
    {
      memberId: 'alice@example.org',
      change: 'revoked',
      groups: [],
      capabilities: [],
    },
  );
  assert.equal(revoke[0].type, 'nocodb.access.revoke');
  assert.equal(revoke[0].payload.destructive, false);
  assert.equal(revoke[0].payload.mode, 'remove-role-preserve-user');
});

test('nocodb health reports unknown when unconfigured and down on probe failure', async () => {
  const unconfigured = createNocodbPlugin();
  assert.equal((await unconfigured.health({})).status, 'unknown');

  const failing = createNocodbPlugin({
    baseUrl: 'https://nocodb.example.org',
    apiToken: 'test-token',
    workspaceId: 'ws-demo',
    probe: async () => {
      throw new Error('workspace unreachable');
    },
  });
  const down = await failing.health({});
  assert.equal(down.status, 'down');
  assert.equal(down.probes[0].status, 'down');

  const healthy = createNocodbPlugin({
    baseUrl: 'https://nocodb.example.org',
    apiToken: 'test-token',
    workspaceId: 'ws-demo',
    probe: async () => ({ ok: true }),
  });
  assert.equal((await healthy.health({})).status, 'ok');
});

test('nextcloud version pins and upgrade guard enforce NC 33-34 window', () => {
  const plugin = createNextcloudPlugin();
  assert.equal(plugin.id, 'nextcloud');
  assert.equal(plugin.contractVersion, 2);
  assert.deepEqual(plugin.capabilities, ['cap-nextcloud']);
  assert.deepEqual(plugin.versionPins, [
    {
      provider: 'nextcloud',
      min: '33.0.0',
      max: '34.99.99',
      reason: 'ProjectHub NC 33-34 compatibility',
    },
  ]);

  const rejected = plugin.checkUpgradeGuard('35.0.0');
  assert.equal(rejected.allowed, false);
  assert.match(rejected.reason, /35\.0\.0/);
  assert.match(rejected.reason, /34\.99\.99/);

  const allowed = plugin.checkUpgradeGuard('34.0.1');
  assert.equal(allowed.allowed, true);
  assert.match(allowed.reason, /33\.0\.0/);

  assert.equal(plugin.checkUpgradeGuard('33.0.0').allowed, true);
  assert.equal(plugin.checkUpgradeGuard('32.9.9').allowed, false);
  assert.equal(plugin.checkUpgradeGuard('34.100.0').allowed, false);
  assert.equal(plugin.checkUpgradeGuard('not-a-version').allowed, false);
});

test('nextcloud onSiloCreated emits Collective and ProjectHub provisioning effects', () => {
  const plugin = createNextcloudPlugin();
  const effects = plugin.onSiloCreated(
    {},
    { slug: 'alpha', name: 'Alpha Project', group: 'proj-alpha' },
  );
  assert.ok(Array.isArray(effects));
  assert.equal(effects.length, 2);
  const collective = effects.find((effect) => effect.type === 'nextcloud.collective.provision');
  const projecthub = effects.find((effect) => effect.type === 'nextcloud.projecthub.provision');
  assert.ok(collective);
  assert.ok(projecthub);
  assert.equal(collective.payload.circleName, 'proj-alpha');
  assert.equal(collective.payload.group, 'proj-alpha');
  assert.equal(projecthub.payload.collective, 'proj-alpha');
  assert.equal(projecthub.payload.projectSlug, 'proj-alpha');
});

test('nextcloud reconcile detects collective-to-proj-circle drift and repairs non-destructively', () => {
  const plugin = createNextcloudPlugin();
  const context = {
    collectives: [
      { slug: 'proj-alpha', name: 'Alpha', group: 'proj-alpha' },
      { slug: 'proj-beta', name: 'Beta', group: 'proj-beta' },
    ],
    circles: [
      { id: 'c1', name: 'proj-alpha', collective: 'proj-alpha' },
      { id: 'c2', name: 'orphan-team' },
    ],
  };
  const report = plugin.reconcile(context);
  assert.equal(report.pluginId, 'nextcloud');
  assert.equal(report.status, 'drift');
  assert.equal(report.driftCount, 1);
  assert.equal(report.items[0].id, 'circle:proj-beta');
  assert.equal(report.items[0].kind, 'missing');
  assert.equal(report.items[0].expected, 'proj-beta');

  const repair = plugin.repair(context, report);
  assert.equal(repair.pluginId, 'nextcloud');
  assert.deepEqual(repair.repaired, ['circle:proj-beta']);
  assert.equal(repair.effects.length, 1);
  assert.equal(repair.effects[0].type, 'nextcloud.circle.ensure');
  assert.equal(repair.effects[0].payload.circleName, 'proj-beta');
  assert.equal(repair.effects[0].payload.destructive, false);
  assert.equal(repair.effects[0].payload.preserveMembership, true);
});

test('nextcloud reconcile flags mismatched circle names and orphan proj-* circles', () => {
  const plugin = createNextcloudPlugin({
    collectives: [{ slug: 'proj-gamma', name: 'Gamma', group: 'proj-gamma' }],
    circles: [
      { id: 'c1', name: 'Gamma Team', collective: 'proj-gamma' },
      { id: 'c2', name: 'proj-orphan' },
    ],
  });
  const report = plugin.reconcile({});
  assert.equal(report.status, 'drift');
  assert.equal(report.driftCount, 2);
  const kinds = report.items.map((item) => `${item.id}:${item.kind}`).sort();
  assert.deepEqual(kinds, ['circle:proj-gamma:mismatched', 'circle:proj-orphan:extra']);

  const repair = plugin.repair({}, report);
  assert.equal(repair.effects.length, 2);
  for (const effect of repair.effects) {
    assert.equal(effect.payload.destructive, false);
  }
  assert.ok(repair.effects.some((effect) => effect.type === 'nextcloud.circle.ensure'));
  assert.ok(repair.effects.some((effect) => effect.type === 'nextcloud.collective.provision'));
});

test('nextcloud health unknown when unconfigured and down when probe fails', async () => {
  const plugin = createNextcloudPlugin();
  assert.equal((await plugin.health({})).status, 'unknown');

  const failing = createNextcloudPlugin({
    baseUrl: 'https://cloud.example.org',
    probe: async () => ({ status: 'down' }),
  });
  assert.equal((await failing.health({})).status, 'down');
});

test('mail plugin exposes v1 contract and reply-address round-trip', () => {
  const plugin = createMailPlugin({
    relayDomain: 'relay.example.org',
    transport: 'preview',
  });
  assert.equal(plugin.id, 'mail');
  assert.equal(plugin.contractVersion, 2);
  assert.deepEqual(plugin.capabilities, ['cap-mail-admin']);

  const token = 'tok_ABC-123';
  const address = plugin.buildReplyAddress(token);
  assert.equal(address, 'reply+tok_ABC-123@relay.example.org');
  assert.equal(plugin.parseReplyAddress(address), token);
  assert.equal(plugin.parseReplyAddress('Reply+tok_ABC-123@RELAY.example.org'), token);
  assert.equal(
    plugin.parseReplyAddress('Commons <reply+tok_ABC-123@relay.example.org>'),
    token,
  );
  assert.equal(plugin.parseReplyAddress('reply+tok@other.example.org'), null);
  assert.equal(plugin.parseReplyAddress('someone@relay.example.org'), null);
  assert.equal(plugin.parseReplyAddress('reply+@relay.example.org'), null);
  assert.throws(() => plugin.buildReplyAddress(''));
  assert.throws(() => plugin.buildReplyAddress('bad token'));
});

test('mail plugin health supports preview, smtp, and mailgun transports', async () => {
  const preview = createMailPlugin({ relayDomain: 'relay.example.org', transport: 'preview' });
  const previewHealth = await preview.health({});
  // ADR-002: preview delivers nothing, and an unprobed transport is not known to work.
  assert.equal(previewHealth.status, 'unknown');
  assert.equal(previewHealth.details.transport, 'preview');

  const smtpUnprobed = createMailPlugin({ transport: 'smtp', smtp: { host: 'smtp.example.org', port: 587 } });
  assert.equal((await smtpUnprobed.health({})).status, 'unknown');
  const mailgunUnprobed = createMailPlugin({ transport: 'mailgun', mailgun: { apiKey: 'key-test', domain: 'mg.example.org' } });
  assert.equal((await mailgunUnprobed.health({})).status, 'unknown');

  const smtpUnconfigured = createMailPlugin({ transport: 'smtp' });
  assert.equal((await smtpUnconfigured.health({})).status, 'unknown');

  const smtpOk = createMailPlugin({
    transport: 'smtp',
    smtp: { host: 'smtp.example.org', port: 587 },
    probe: async () => ({ status: 'ok' }),
  });
  assert.equal((await smtpOk.health({})).status, 'ok');

  const mailgunUnconfigured = createMailPlugin({ transport: 'mailgun' });
  assert.equal((await mailgunUnconfigured.health({})).status, 'unknown');

  const mailgunOk = createMailPlugin({
    transport: 'mailgun',
    mailgun: { apiKey: 'key-test', domain: 'mg.example.org' },
    fetch: async () => ({ ok: true, status: 200 }),
  });
  const mailgunHealth = await mailgunOk.health({});
  assert.equal(mailgunHealth.status, 'ok');
  assert.equal(mailgunHealth.details.transport, 'mailgun');
});

test('mail reconcile detects missing mailboxes and emits non-destructive repair effects', () => {
  const plugin = createMailPlugin({ relayDomain: 'relay.example.org' });
  const report = plugin.reconcile({
    members: [
      { email: 'alice@example.org' },
      { email: 'bob@example.org' },
    ],
    observed: {
      mailboxes: [{ email: 'alice@example.org' }],
    },
  });
  assert.equal(report.status, 'drift');
  assert.equal(report.driftCount, 1);
  assert.equal(report.items[0].id, 'mail:mailbox:bob@example.org');
  assert.equal(report.items[0].kind, 'missing');

  const repair = plugin.repair({}, report);
  assert.equal(repair.effects.length, 1);
  assert.equal(repair.effects[0].type, 'mail.mailbox.provision');
  assert.equal(repair.effects[0].payload.email, 'bob@example.org');
  assert.equal(repair.effects[0].payload.destructive, false);
});

test('every plugin entry point validates as a v2 manifest', async () => {
  const { validatePluginManifest } = await import('../../packages/core/src/index.mjs');
  const { createForumPlugin } = await import('../forum/plugin.mjs');
  for (const plugin of [
    createNocodbPlugin(),
    createNextcloudPlugin(),
    createMailPlugin(),
    createForumPlugin(),
  ]) {
    const result = validatePluginManifest(plugin);
    assert.deepEqual(result.errors, [], plugin.id);
    assert.equal(result.contractVersion, 2, plugin.id);
    assert.deepEqual(result.warnings, [], plugin.id);
  }
});

test('mail plugin declares its hosted relay as optional and off by default', () => {
  const svc = createMailPlugin().sovereignty.externalServices.find((s) => s.name === 'Mailgun');
  assert.ok(svc);
  assert.equal(svc.optional, true);
  assert.equal(svc.defaultEnabled, false);
  assert.ok(svc.exitPath.length > 0);
});

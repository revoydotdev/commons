/**
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiGovernance, AI_CAPABILITIES } from '../src/ai-governance.mjs';

const admin = { id: 'admin-1', isAdmin: true };
const T = Date.parse('2027-01-02T00:00:00Z');

test('default is off for every capability and group', () => {
  const g = createAiGovernance({ clock: () => T });
  for (const capability of AI_CAPABILITIES) {
    const d = g.checkAiGrant({ groupId: 'podcast', capability, hardwareOwner: 'member' });
    assert.deepEqual([d.allowed, d.reason], [false, 'not-granted']);
  }
  assert.equal(g.getGrant('podcast', 'ai-captions').hardwarePolicy, 'owned-only');
});

test('grant is per group and owned-only denies hosted and unknown hardware', () => {
  const g = createAiGovernance({ clock: () => T });
  g.setGrant({ actor: admin, groupId: 'podcast', capability: 'ai-captions', enabled: true });
  assert.equal(g.checkAiGrant({ groupId: 'podcast', capability: 'ai-captions', hardwareOwner: 'member' }).allowed, true);
  assert.equal(g.checkAiGrant({ groupId: 'podcast', capability: 'ai-captions', hardwareOwner: 'organisation' }).allowed, true);
  assert.equal(g.checkAiGrant({ groupId: 'podcast', capability: 'ai-captions', hardwareOwner: 'third-party' }).reason, 'hardware-policy-owned-only');
  assert.equal(g.checkAiGrant({ groupId: 'podcast', capability: 'ai-captions', hardwareOwner: 'unknown' }).allowed, false);
  assert.equal(g.checkAiGrant({ groupId: 'other', capability: 'ai-captions', hardwareOwner: 'member' }).allowed, false);
  assert.equal(g.checkAiGrant({ groupId: 'podcast', capability: 'ai-translation', hardwareOwner: 'member' }).allowed, false);
});

test('allow-hosted-fallback permits third-party but never unknown', () => {
  const g = createAiGovernance({ clock: () => T });
  g.setGrant({ actor: admin, groupId: 'hub', capability: 'ai-transcription', enabled: true, hardwarePolicy: 'allow-hosted-fallback' });
  assert.equal(g.checkAiGrant({ groupId: 'hub', capability: 'ai-transcription', hardwareOwner: 'third-party' }).reason, 'granted-hosted-fallback');
  assert.equal(g.checkAiGrant({ groupId: 'hub', capability: 'ai-transcription', hardwareOwner: 'unknown' }).allowed, false);
  assert.equal(g.checkAiGrant({ groupId: 'hub', capability: 'ai-transcription' }).allowed, false);
});

test('retention grant needs no hardware owner', () => {
  const g = createAiGovernance({ clock: () => T });
  g.setGrant({ actor: admin, groupId: 'hub', capability: 'ai-transcript-retention', enabled: true });
  assert.equal(g.checkAiGrant({ groupId: 'hub', capability: 'ai-transcript-retention' }).allowed, true);
});

test('changes are audited with actor, time, before and after', () => {
  const g = createAiGovernance({ clock: () => T });
  g.setGrant({ actor: admin, groupId: 'hub', capability: 'ai-captions', enabled: true });
  g.setGrant({ actor: admin, groupId: 'hub', capability: 'ai-captions', enabled: false });
  const log = g.auditLog();
  assert.equal(log.length, 2);
  assert.equal(log[0].actorId, 'admin-1');
  assert.equal(log[0].at, '2027-01-02T00:00:00.000Z');
  assert.equal(log[0].before.enabled, false);
  assert.equal(log[0].after.enabled, true);
  assert.equal(log[1].before.enabled, true);
  assert.equal(g.checkAiGrant({ groupId: 'hub', capability: 'ai-captions', hardwareOwner: 'member' }).allowed, false);
});

test('validation and authorization', () => {
  const g = createAiGovernance({ clock: () => T, policy: { roleGroups: { admins: 'org-admins', members: 'org-members' } } });
  assert.throws(() => g.setGrant({ actor: { id: 'm', groups: ['org-members'] }, groupId: 'x', capability: 'ai-captions', enabled: true }), /admins/);
  assert.doesNotThrow(() => g.setGrant({ actor: { id: 'a', groups: ['org-admins'] }, groupId: 'x', capability: 'ai-captions', enabled: true }));
  assert.throws(() => g.setGrant({ actor: admin, groupId: 'x', capability: 'ai-mind-reading', enabled: true }), /capability/);
  assert.throws(() => g.setGrant({ actor: admin, groupId: 'x', capability: 'ai-captions', enabled: true, hardwarePolicy: 'yolo' }), /hardwarePolicy/);
  assert.throws(() => g.setGrant({ groupId: 'x', capability: 'ai-captions', enabled: true }), /actor/);
  assert.equal(g.auditLog().length, 1);
});

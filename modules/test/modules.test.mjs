/**
 * Unit tests for Commons core modules (membership, directory, cms, ops).
 * @license AGPL-3.0-or-later
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createJobQueue, createCommandBus, createInMemoryIdentityAdapter } from '../../packages/core/src/index.mjs';
import { createMembershipModule } from '../membership/server.mjs';
import { createDirectoryModule } from '../directory/server.mjs';
import { createCmsModule } from '../cms/server.mjs';
import { createOpsModule } from '../ops/server.mjs';

test('membership apply -> approve provisions identity and directory search finds member', async () => {
  const identity = createInMemoryIdentityAdapter();
  const jobs = createJobQueue();
  const commands = createCommandBus();
  const membership = createMembershipModule({ identity, jobs, commands });
  const directory = createDirectoryModule({
    config: { policy: { siloPrefix: 'proj-', hiddenSilos: ['proj-superadmin'] } },
    identity,
  });

  const app = await membership.apply({
    email: 'ada@example.org',
    displayName: 'Ada Researcher',
    bio: 'Labor systems analyst',
  });
  assert.ok(app.id);

  await membership.approve(app.id, 'admin@example.org');
  const found = await directory.search({ query: 'Ada' });
  assert.equal(found.length, 1);
  assert.equal(found[0].email, 'ada@example.org');
});

test('cms module saves drafts, publishes, and records revision history', async () => {
  const commands = createCommandBus();
  const cms = createCmsModule({ commands });

  const initial = cms.listBlocks('home');
  assert.ok(initial.length >= 2);

  await cms.saveDraft('home.hero', '<h1>Updated Draft</h1>', 'editor@example.org');
  const afterDraft = cms.listBlocks('home').find((b) => b.key === 'home.hero');
  assert.equal(afterDraft.draftHtml, '<h1>Updated Draft</h1>');
  assert.notEqual(afterDraft.liveHtml, '<h1>Updated Draft</h1>');

  await cms.publish('home.hero', 'editor@example.org');
  const afterPub = cms.listBlocks('home').find((b) => b.key === 'home.hero');
  assert.equal(afterPub.liveHtml, '<h1>Updated Draft</h1>');
  assert.equal(cms.revisions('home.hero').length, 1);
});

test('ops module never reports unknown as ok and exports Prometheus metrics', async () => {
  const identity = createInMemoryIdentityAdapter();
  const jobs = createJobQueue();
  const commands = createCommandBus();
  const stubPlugin = {
    id: 'demo-plugin',
    health: async () => ({ status: 'unknown', detail: 'not configured' }),
    reconcile: async () => ({ pluginId: 'demo-plugin', status: 'drift', driftCount: 2, items: [{ id: '1' }, { id: '2' }] }),
  };

  const ops = createOpsModule({ jobs, commands, plugins: [stubPlugin], identity });
  const h = await ops.health();
  assert.equal(h.status, 'unknown');

  const rec = await ops.reconcileAll();
  assert.equal(rec.totalDrift, 2);

  const prom = await ops.metricsPrometheus();
  assert.match(prom, /commons_health_status\{status="unknown"\} 0/);
  assert.match(prom, /commons_plugin_drift_total 2/);
  assert.match(prom, /commons_durable_jobs_dead_letter_total 0/);
});

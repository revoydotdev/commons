/**
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUsageLedger, buildSovereigntyReport, renderSovereigntyMetrics, summarizeSovereignty,
} from '../src/sovereignty.mjs';

const T0 = Date.parse('2027-01-02T00:00:00.000Z');
const HOUR = 3600 * 1000;

function ev(over = {}) {
  return {
    type: 'inference', capability: 'ai-captions', model: 'parakeet-tdt-0.6b', providerId: 'compute-pool',
    nodeId: 'node-1', hardwareOwner: 'member', startedAt: new Date(T0 - HOUR).toISOString(),
    durationMs: 1000, ok: true, ...over,
  };
}
const v2 = (over = {}) => ({
  id: 'p2', contractVersion: 2, provides: [{ interface: 'x/v1', kind: 'bespoke' }],
  sovereignty: { runsOn: 'self-hosted', exitPath: 'export', externalServices: [] }, ...over,
});

test('record validates shape and rejects unexpected fields', () => {
  const ledger = createUsageLedger({ clock: () => T0 });
  assert.ok(ledger.record(ev()));
  for (const extra of [{ memberId: 'm1' }, { text: 'hello' }, { audio: 'AAAA' }, { userEmail: 'a@b.c' }]) {
    assert.throws(() => ledger.record(ev(extra)), (e) => e.code === 'INVALID_USAGE_EVENT' && !/m1|hello|AAAA|a@b/.test(e.message));
  }
  assert.throws(() => ledger.record(ev({ hardwareOwner: 'cloud' })));
  assert.throws(() => ledger.record(ev({ durationMs: -1 })));
  assert.throws(() => ledger.record(ev({ nodeId: 'Alice Smith joined' })), /nodeId/);
  assert.throws(() => ledger.record(ev({ model: 'a transcript of what was said' })));
  assert.equal(ledger.size(), 1);
});

test('retention drops old events', () => {
  let now = T0;
  const ledger = createUsageLedger({ clock: () => now, retention: 2 * HOUR });
  ledger.record(ev());
  assert.equal(ledger.size(), 1);
  now = T0 + 3 * HOUR;
  assert.equal(ledger.size(), 0);
});

test('shares are per capability and unknown is never folded into owned', () => {
  const ledger = createUsageLedger({ clock: () => T0 });
  ledger.record(ev({ hardwareOwner: 'member', durationMs: 600 }));
  ledger.record(ev({ hardwareOwner: 'organisation', durationMs: 200 }));
  ledger.record(ev({ hardwareOwner: 'third-party', durationMs: 100 }));
  ledger.record(ev({ hardwareOwner: 'unknown', durationMs: 100 }));
  ledger.record(ev({ capability: 'ai-translation', hardwareOwner: 'third-party', durationMs: 50 }));
  const r = buildSovereigntyReport({ manifests: [v2()], usage: ledger, window: { hours: 24 }, clock: () => T0 });
  const cap = r.capabilities.find((c) => c.capability === 'ai-captions');
  assert.equal(cap.share.member, 0.6);
  assert.equal(cap.share.organisation, 0.2);
  assert.equal(cap.share['third-party'], 0.1);
  assert.equal(cap.share.unknown, 0.1);
  assert.equal(cap.ownedShare, 0.8);
  assert.equal(r.capabilities.find((c) => c.capability === 'ai-translation').share['third-party'], 1);
  assert.equal(r.status, 'unknown'); // unknown share present; hosted share is under the threshold
});

test('unknown hardware raises status to unknown, not ok', () => {
  const r = buildSovereigntyReport({
    manifests: [v2()], clock: () => T0,
    usage: [ev({ hardwareOwner: 'member' }), ev({ hardwareOwner: 'unknown' })],
  });
  assert.equal(r.status, 'unknown');
  assert.ok(r.overall.unknownShare > 0);
});

test('no usage in window is unknown, not ok', () => {
  const r = buildSovereigntyReport({ manifests: [v2()], usage: [], clock: () => T0 });
  assert.equal(r.status, 'unknown');
  assert.equal(r.overall.ownedShare, null);
  assert.deepEqual(r.capabilities, []);
  const old = ev({ startedAt: new Date(T0 - 48 * HOUR).toISOString() });
  assert.equal(buildSovereigntyReport({ manifests: [v2()], usage: [old], window: { hours: 24 }, clock: () => T0 }).status, 'unknown');
});

test('all owned with declared providers is ok', () => {
  const r = buildSovereigntyReport({ manifests: [v2()], usage: [ev()], clock: () => T0 });
  assert.equal(r.status, 'ok');
});

test('v1 manifest or missing sovereignty block counts as unknown', () => {
  const r = buildSovereigntyReport({
    manifests: [{ id: 'old', contractVersion: 1 }, { id: 'half', contractVersion: 2 }],
    usage: [ev()], clock: () => T0,
  });
  assert.equal(r.status, 'unknown');
  assert.deepEqual(r.providers.map((p) => p.sovereignty), ['unknown', 'unknown']);
});

test('dependency map flags missing exit paths; required one degrades', () => {
  const m = v2({
    id: 'asr',
    sovereignty: {
      runsOn: 'mixed', exitPath: null,
      externalServices: [
        { name: 'OpenRouter', purpose: 'ASR fallback', dataShared: ['audio'], optional: true, defaultEnabled: false, exitPath: 'disable fallback' },
        { name: 'Mailgun', purpose: 'mail', dataShared: ['email'], optional: false, defaultEnabled: true },
      ],
    },
  });
  const r = buildSovereigntyReport({ manifests: [m], usage: [ev()], clock: () => T0 });
  assert.equal(r.dependencies.length, 2);
  const or = r.dependencies.find((d) => d.name === 'OpenRouter');
  assert.deepEqual([or.optional, or.defaultEnabled, or.exitPath], [true, false, 'disable fallback']);
  assert.ok(r.flags.some((f) => f.kind === 'dependency-without-exit-path' && f.name === 'Mailgun'));
  assert.ok(r.flags.some((f) => f.kind === 'provider-without-exit-path' && f.provider === 'asr'));
  assert.equal(r.status, 'degraded');
});

test('hosted share above threshold degrades', () => {
  const r = buildSovereigntyReport({
    manifests: [v2()], clock: () => T0, hostedThreshold: 0.25,
    usage: [ev({ hardwareOwner: 'third-party', durationMs: 500 }), ev({ durationMs: 500 })],
  });
  assert.equal(r.status, 'degraded');
});

test('metrics omit absent shares and emit one-hot status', () => {
  const empty = renderSovereigntyMetrics(buildSovereigntyReport({ manifests: [v2()], usage: [], clock: () => T0 }));
  assert.ok(!empty.includes('commons_sovereignty_inference_share{'));
  assert.ok(empty.includes('commons_sovereignty_status{status="unknown"} 1'));
  assert.ok(empty.includes('commons_sovereignty_external_dependencies{optional="true"} 0'));
  const text = renderSovereigntyMetrics(buildSovereigntyReport({ manifests: [v2()], usage: [ev()], clock: () => T0 }));
  assert.ok(text.includes('commons_sovereignty_inference_share{capability="ai-captions",owner="member"} 1'));
  assert.ok(text.includes('commons_sovereignty_inference_share{capability="ai-captions",owner="unknown"} 0'));
});

test('summary and report carry no event-level data', () => {
  const r = buildSovereigntyReport({ manifests: [v2()], usage: [ev()], clock: () => T0 });
  const json = JSON.stringify(r);
  assert.ok(!json.includes('node-1'));
  assert.equal(summarizeSovereignty(r).status, 'ok');
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCapabilityRegistry } from '../src/index.mjs';

function plugin(id, iface, kind = 'bespoke', status = 'ok') {
  return {
    id,
    contractVersion: 2,
    capabilities: [],
    provides: [{ interface: iface, kind }],
    sovereignty: {
      runsOn: 'self-hosted',
      upstream: null,
      externalServices: [],
      exitPath: 'export',
    },
    health: async () => ({ status, probes: [{ name: 'p', status }] }),
  };
}

test('resolve returns the sole provider and null for unknown interfaces', () => {
  const a = plugin('tables-native', 'tables/v1');
  const reg = createCapabilityRegistry({ plugins: [a] });
  assert.equal(reg.resolve('tables/v1'), a);
  assert.equal(reg.resolve('files/v1'), null);
});

test('two providers need an explicit choice, and the choice must be a provider', () => {
  const a = plugin('tables-native', 'tables/v1');
  const b = plugin('nocodb', 'tables/v1', 'upstream-adapter');
  assert.throws(() => createCapabilityRegistry({ plugins: [a, b] }), /2 providers/);
  const reg = createCapabilityRegistry({
    plugins: [a, b],
    capabilityProviders: { 'tables/v1': 'nocodb' },
  });
  assert.equal(reg.resolve('tables/v1'), b);
  assert.throws(
    () => createCapabilityRegistry({ plugins: [a, b], capabilityProviders: { 'tables/v1': 'other' } }),
    /does not provide/,
  );
});

test('invalid manifests are rejected at construction', () => {
  const bad = plugin('x', 'tables/v1');
  delete bad.sovereignty;
  assert.throws(() => createCapabilityRegistry({ plugins: [bad] }), /invalid manifest/);
});

test('required interface with no provider is an unknown probe, never ok', async () => {
  const reg = createCapabilityRegistry({
    plugins: [plugin('tables-native', 'tables/v1')],
    capabilityProviders: { 'tables/v1': 'tables-native', 'files/v1': 'missing-plugin' },
  });
  const report = await reg.health();
  assert.equal(report.status, 'unknown');
  const probe = report.probes.find((p) => p.name === 'interface:files/v1');
  assert.equal(probe.status, 'unknown');
  assert.equal(report.probes.find((p) => p.name === 'interface:tables/v1').status, 'ok');
});

test('health reflects provider status and survives a throwing provider', async () => {
  const down = plugin('a', 'a/v1', 'bespoke', 'down');
  const boom = plugin('b', 'b/v1');
  boom.health = async () => {
    throw new Error('secret-token-123');
  };
  const report = await createCapabilityRegistry({ plugins: [down, boom] }).health();
  assert.equal(report.status, 'down');
  assert.ok(!JSON.stringify(report).includes('secret-token-123'));
  const empty = await createCapabilityRegistry({ plugins: [] }).health();
  assert.equal(empty.status, 'unknown');
});

test('describe is serialisable and lists providers, kinds and sovereignty', () => {
  const a = plugin('tables-native', 'tables/v1');
  const reg = createCapabilityRegistry({
    plugins: [a],
    capabilityProviders: { 'tables/v1': 'tables-native', 'files/v1': 'none' },
  });
  const d = JSON.parse(JSON.stringify(reg.describe()));
  const tables = d.interfaces.find((i) => i.interface === 'tables/v1');
  assert.equal(tables.provider.pluginId, 'tables-native');
  assert.equal(tables.provider.kind, 'bespoke');
  assert.equal(tables.provider.sovereignty.runsOn, 'self-hosted');
  assert.deepEqual(tables.candidates, ['tables-native']);
  const files = d.interfaces.find((i) => i.interface === 'files/v1');
  assert.equal(files.provider, null);
  assert.equal(files.required, true);
});

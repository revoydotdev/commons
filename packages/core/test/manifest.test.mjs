// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { validatePluginManifest } from '../src/index.mjs';

const health = async () => ({ status: 'ok', probes: [{ name: 'x', status: 'ok' }] });

function v2(overrides = {}) {
  return {
    id: 'tables-native',
    contractVersion: 2,
    capabilities: ['cap-tables-read'],
    provides: [{ interface: 'tables/v1', kind: 'bespoke' }],
    sovereignty: {
      runsOn: 'self-hosted',
      upstream: null,
      dataLocation: 'deployment-postgres',
      externalServices: [],
      exitPath: 'pg_dump',
    },
    health,
    ...overrides,
  };
}

const svc = (extra = {}) => ({
  name: 'OpenRouter',
  purpose: 'ASR fallback',
  dataShared: ['audio'],
  optional: true,
  defaultEnabled: false,
  exitPath: 'disable fallback',
  ...extra,
});

test('v1 plugins remain valid and need no sovereignty block', () => {
  const r = validatePluginManifest({ id: 'old', contractVersion: 1, capabilities: [], health });
  assert.equal(r.ok, true);
  assert.equal(r.contractVersion, 1);
});

test('unknown contract version and non-objects are rejected', () => {
  assert.equal(validatePluginManifest({ ...v2(), contractVersion: 3 }).ok, false);
  assert.equal(validatePluginManifest(null).ok, false);
});

test('a good v2 manifest validates', () => {
  const r = validatePluginManifest(v2());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test('v2 without sovereignty is invalid', () => {
  const p = v2();
  delete p.sovereignty;
  const r = validatePluginManifest(p);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /sovereignty/);
});

test('v2 provides must be well-formed', () => {
  assert.equal(validatePluginManifest(v2({ provides: [] })).ok, false);
  assert.equal(validatePluginManifest(v2({ provides: [{ interface: 'tables', kind: 'bespoke' }] })).ok, false);
  assert.equal(validatePluginManifest(v2({ provides: [{ interface: 'tables/v1', kind: 'magic' }] })).ok, false);
  const dup = [
    { interface: 'tables/v1', kind: 'bespoke' },
    { interface: 'tables/v1', kind: 'bespoke' },
  ];
  assert.match(validatePluginManifest(v2({ provides: dup })).errors.join(' '), /twice/);
});

test('sovereignty fields are checked', () => {
  const base = v2().sovereignty;
  assert.equal(validatePluginManifest(v2({ sovereignty: { ...base, runsOn: 'cloud' } })).ok, false);
  const noUpstream = { ...base };
  delete noUpstream.upstream;
  assert.equal(validatePluginManifest(v2({ sovereignty: noUpstream })).ok, false);
  assert.equal(validatePluginManifest(v2({ sovereignty: { ...base, upstream: { license: 'MIT' } } })).ok, false);
  assert.equal(validatePluginManifest(v2({ sovereignty: { ...base, exitPath: '' } })).ok, false);
  assert.equal(validatePluginManifest(v2({ sovereignty: { ...base, externalServices: undefined } })).ok, false);
});

test('external service entries require every field', () => {
  const base = v2().sovereignty;
  for (const key of ['name', 'purpose', 'dataShared', 'optional', 'defaultEnabled', 'exitPath']) {
    const bad = svc();
    delete bad[key];
    const r = validatePluginManifest(v2({ sovereignty: { ...base, externalServices: [bad] } }));
    assert.equal(r.ok, false, key);
    assert.match(r.errors.join(' '), new RegExp(`externalServices\\[0\\]\\.${key}`));
  }
  const ok = validatePluginManifest(v2({ sovereignty: { ...base, externalServices: [svc()] } }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.warnings, []);
});

test('hosted provider with a default-enabled external service warns, not errors', () => {
  const base = v2().sovereignty;
  const r = validatePluginManifest(
    v2({
      provides: [{ interface: 'asr/v1', kind: 'hosted' }],
      sovereignty: { ...base, runsOn: 'third-party', externalServices: [svc({ defaultEnabled: true })] },
    }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /opt-in/);
});

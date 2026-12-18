// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { CATALOG_PATH, loadManifests, renderCatalog } from './build-catalog.mjs';

const committed = JSON.parse(await readFile(CATALOG_PATH, 'utf8'));
const manifests = await loadManifests();
const byId = new Map(committed.components.map((c) => [c.id, c]));

test('committed catalog equals a fresh build', async () => {
  assert.equal(await readFile(CATALOG_PATH, 'utf8'), await renderCatalog());
});

test('every plugin id and interface exists in the manifests', () => {
  for (const c of committed.components) {
    for (const id of c.pluginIds) assert.ok(manifests.has(id), `${c.id}: unknown plugin ${id}`);
    const provided = new Set(c.pluginIds.flatMap((id) => manifests.get(id).provides.map((p) => p.interface)));
    assert.deepEqual([...provided].sort(), [...c.interfaces].sort(), `${c.id}: interfaces differ from manifests`);
    for (const [iface, pid] of Object.entries(c.providers)) assert.ok(c.pluginIds.includes(pid), `${c.id}: ${iface}`);
  }
});

test('every manifest is reachable from some catalog entry', () => {
  const used = new Set(committed.components.flatMap((c) => c.pluginIds));
  for (const id of manifests.keys()) assert.ok(used.has(id), `plugin ${id} has no catalog entry`);
});

test('each interface has at most one default provider', () => {
  const seen = new Map();
  for (const c of committed.components.filter((x) => x.default)) {
    for (const iface of c.interfaces) {
      assert.ok(!seen.has(iface), `${iface} has two default providers: ${seen.get(iface)} and ${c.id}`);
      seen.set(iface, c.id);
    }
  }
});

test('ids are unique, requires resolve, and there are no cycles', () => {
  assert.equal(byId.size, committed.components.length);
  for (const c of committed.components) {
    for (const r of c.requires) assert.ok(byId.has(r), `${c.id} requires unknown ${r}`);
  }
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 'done') return;
    assert.notEqual(state.get(id), 'open', `cycle: ${[...trail, id].join(' -> ')}`);
    state.set(id, 'open');
    for (const r of byId.get(id).requires) visit(r, [...trail, id]);
    state.set(id, 'done');
  };
  for (const id of byId.keys()) visit(id, []);
});

test('core entries are always-on and defaulted; core never depends on optional entries', () => {
  const core = committed.components.filter((c) => c.core);
  assert.deepEqual(core.map((c) => c.id), ['postgres', 'identity', 'portal', 'nginx']);
  for (const c of core) {
    assert.ok(c.default);
    for (const r of c.requires) assert.ok(byId.get(r).core, `${c.id} requires non-core ${r}`);
  }
});

test('container pins are exact tags, never latest or floating', () => {
  for (const c of committed.components) {
    for (const k of c.containers) {
      assert.ok(k.pin && !['latest', 'stable', 'main'].includes(k.pin), `${c.id}/${k.name}: pin ${k.pin}`);
      assert.match(k.pin, /\d+\.\d+/, `${c.id}/${k.name}: pin should carry a version`);
      assert.ok(!k.image.includes(':'), `${c.id}/${k.name}: tag belongs in pin`);
    }
  }
});

test('no two entries claim the same port', () => {
  const owners = new Map();
  for (const c of committed.components) {
    for (const p of c.ports) {
      assert.ok(!owners.has(p.port), `port ${p.port}: ${owners.get(p.port)} and ${c.id}`);
      owners.set(p.port, c.id);
    }
  }
});

test('file sources named in the catalog exist in the repository', async () => {
  const { access } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const c of committed.components) {
    for (const f of c.files) await access(`${root}${f.src}`);
    if (c.compose) await access(`${root}${c.compose.dir}`);
  }
});

test('hosted-kind providers are never default', () => {
  for (const c of committed.components.filter((x) => x.default)) {
    assert.ok(!Object.values(c.kinds).includes('hosted'), `${c.id}`);
  }
});

test('external services that default on are flagged in the catalog', () => {
  const forum = byId.get('forum');
  assert.ok(forum.sovereignty.externalServices.some((s) => s.defaultEnabled));
  assert.ok(byId.get('compute').sovereignty.externalServices.every((s) => !s.defaultEnabled));
});

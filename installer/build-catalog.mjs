#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
//
// Builds installer/catalog.json from the plugin manifests plus
// installer/catalog-overrides.json (install facts manifests do not carry).
//
// Usage: node installer/build-catalog.mjs [--check]
//   (no flag)  write installer/catalog.json
//   --check    exit 1 if the committed catalog differs from a fresh build

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
export const CATALOG_PATH = path.join(here, 'catalog.json');
export const OVERRIDES_PATH = path.join(here, 'catalog-overrides.json');

const RUNS_ON_RANK = ['self-hosted', 'member-hardware', 'mixed', 'third-party'];

/** Load every plugins/<dir>/plugin.mjs manifest, keyed by manifest id. */
export async function loadManifests(root = repoRoot) {
  const out = new Map();
  const dirs = (await readdir(path.join(root, 'plugins'), { withFileTypes: true }))
    .filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const dir of dirs) {
    const file = path.join(root, 'plugins', dir, 'plugin.mjs');
    let mod;
    try {
      mod = await import(pathToFileURL(file).href);
    } catch (error) {
      if (error && error.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes(file)) continue;
      throw error;
    }
    const factory = mod.default ?? Object.values(mod).find((v) => typeof v === 'function' && /^create/.test(v.name));
    if (typeof factory !== 'function') continue;
    const manifest = factory({ query: async () => ({ rows: [] }) });
    if (manifest && typeof manifest.id === 'string') out.set(manifest.id, manifest);
  }
  return out;
}

function worstRunsOn(values) {
  let idx = 0;
  for (const v of values) idx = Math.max(idx, RUNS_ON_RANK.indexOf(v) === -1 ? 0 : RUNS_ON_RANK.indexOf(v));
  return RUNS_ON_RANK[idx];
}

function service(s) {
  return {
    name: s.name,
    purpose: s.purpose,
    dataShared: [...(s.dataShared ?? [])],
    optional: Boolean(s.optional),
    defaultEnabled: Boolean(s.defaultEnabled),
    exitPath: s.exitPath ?? '',
  };
}

function uniq(list) {
  return [...new Set(list)];
}

/** Pure: build the catalog object from manifests and overrides. */
export function buildCatalog(manifests, overrides) {
  const components = overrides.components.map((o) => {
    const pluginIds = [...(o.pluginIds ?? [])];
    const plugins = pluginIds.map((id) => {
      const m = manifests.get(id);
      if (!m) throw new Error(`component "${o.id}" lists unknown plugin "${id}"`);
      return m;
    });
    const providers = {};
    const kinds = {};
    for (const m of plugins) {
      for (const p of m.provides ?? []) {
        providers[p.interface] = m.id;
        kinds[p.interface] = p.kind;
      }
    }
    const sov = plugins.map((m) => m.sovereignty ?? {});
    const external = [];
    const seen = new Set();
    for (const s of sov) {
      for (const e of s.externalServices ?? []) {
        if (!seen.has(e.name)) { seen.add(e.name); external.push(service(e)); }
      }
    }
    const requiredEnv = uniq(plugins.flatMap((m) => m.infra?.requiredEnv ?? []));
    const runsOn = plugins.length ? worstRunsOn(sov.map((s) => s.runsOn)) : (o.runsOn ?? 'self-hosted');
    const containers = (o.containers ?? []).map((c) => ({
      name: c.name,
      image: c.image,
      pin: c.pin,
      unit: c.unit !== false,
      envFile: c.envFile ?? null,
      volumes: c.volumes ?? [],
      dirs: c.dirs ?? [],
    }));
    return {
      id: o.id,
      title: o.title,
      summary: o.summary,
      interfaces: Object.keys(providers).sort(),
      providers,
      kinds,
      pluginIds,
      capabilities: uniq(plugins.flatMap((m) => m.capabilities ?? [])),
      requires: [...(o.requires ?? [])],
      pacman: [...(o.pacman ?? [])],
      containers,
      compose: o.compose ?? null,
      commands: o.commands ?? [],
      units: [...(o.units ?? [])],
      ports: o.ports ?? [],
      databases: o.databases ?? [],
      files: o.files ?? [],
      envFiles: o.envFiles ?? [],
      env: o.env ?? {},
      vars: o.vars ?? {},
      secrets: [...(o.secrets ?? [])],
      requiredEnv,
      externalEnv: [...(o.externalEnv ?? [])],
      sovereignty: {
        runsOn,
        upstream: plugins.map((m) => m.sovereignty?.upstream?.name).filter(Boolean)[0] ?? null,
        dataLocation: plugins.map((m) => m.sovereignty?.dataLocation).filter(Boolean).join(' ') || (o.dataLocation ?? ''),
        exitPath: plugins.map((m) => m.sovereignty?.exitPath).filter(Boolean).join(' ') || (o.exitPath ?? ''),
        note: o.sovereigntyNote ?? '',
        externalServices: external,
      },
      note: o.note ?? '',
      default: Boolean(o.default),
      core: Boolean(o.core),
    };
  });
  return { catalogVersion: 1, generatedBy: 'installer/build-catalog.mjs', components };
}

export async function renderCatalog(root = repoRoot) {
  const manifests = await loadManifests(root);
  const overrides = JSON.parse(await readFile(path.join(root, 'installer', 'catalog-overrides.json'), 'utf8'));
  return `${JSON.stringify(buildCatalog(manifests, overrides), null, 2)}\n`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const fresh = await renderCatalog();
  if (process.argv.includes('--check')) {
    const current = await readFile(CATALOG_PATH, 'utf8').catch(() => '');
    if (current !== fresh) {
      console.error('installer/catalog.json is stale; run: node installer/build-catalog.mjs');
      process.exit(1);
    }
    console.log('installer/catalog.json is current');
  } else {
    await writeFile(CATALOG_PATH, fresh);
    console.log('wrote installer/catalog.json');
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
//
// Every schema and link module shipped in plugins/ must compose into one gateway. Each module has
// its own tests, but the gateway's cross-module rules (a Node.<Type> rule for every node type, no
// SDL or id-prefix collisions) only bite when they meet, which used to happen first at API startup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGateway } from '../src/index.mjs';

const pluginsDir = fileURLToPath(new URL('../../../plugins/', import.meta.url));

async function loadAll() {
  const schemaModules = [];
  const linkModules = [];
  for (const dir of readdirSync(pluginsDir).sort()) {
    const schemaFile = `${pluginsDir}${dir}/graphql.mjs`;
    if (existsSync(schemaFile)) {
      const mod = await import(pathToFileURL(schemaFile).href);
      if (mod.schemaModule) schemaModules.push(mod.schemaModule);
    }
    const linkFile = `${pluginsDir}${dir}/graphql-links.mjs`;
    if (existsSync(linkFile)) {
      const mod = await import(pathToFileURL(linkFile).href);
      linkModules.push(...(mod.linkModules ?? [mod.linkModule ?? mod.default].filter(Boolean)));
    }
  }
  return { schemaModules, linkModules };
}

const everything = { resolve: () => ({ id: 'fake-provider', health: async () => ({ status: 'ok' }) }) };

test('every shipped schema module composes with every other', async () => {
  const { schemaModules, linkModules } = await loadAll();
  assert.ok(schemaModules.length >= 9, `expected the shipped modules, found ${schemaModules.length}`);
  const gateway = createGateway({ registry: everything, schemaModules, linkModules, logger: { warn() {}, error() {}, info() {} } });
  assert.ok(gateway);
});

test('every shipped node type has a Node.<Type> access rule', async () => {
  const { schemaModules } = await loadAll();
  const missing = [];
  for (const mod of schemaModules) {
    for (const type of Object.keys(mod.nodes ?? {})) {
      if (!(`Node.${type}` in (mod.access ?? {}))) missing.push(`${mod.interface}: Node.${type}`);
    }
  }
  assert.deepEqual(missing, []);
});

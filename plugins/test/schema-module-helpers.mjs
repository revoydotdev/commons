// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Shared checks for schema modules, without graphql-js: the SDL must declare
 * every type the module claims, every access key must name a field that the
 * SDL actually extends, and every root field must have a grant (deny by
 * default means an unlisted root field is unreachable, which is a bug here).
 */

import assert from 'node:assert/strict';

export function checkSchemaModule(mod, { grants, types, prefix }) {
  assert.equal(typeof mod.interface, 'string');
  assert.equal(typeof mod.typeDefs, 'string');
  assert.equal(typeof mod.resolvers, 'function');
  const sdl = mod.typeDefs;
  const balance = (sdl.match(/\{/g) ?? []).length - (sdl.match(/\}/g) ?? []).length;
  assert.equal(balance, 0, 'braces balance');
  for (const t of types) assert.match(sdl, new RegExp(`(?:type|input) ${t}\\b`), `declares ${t}`);
  for (const m of sdl.matchAll(/(?:type|input|interface) ([A-Z]\w*)/g)) {
    if (m[1] === 'Query' || m[1] === 'Mutation') continue;
    if (m[1] === 'Node') continue;
    assert.ok(m[1].startsWith(prefix), `type ${m[1]} is namespaced with ${prefix}`);
  }
  const roots = { Query: [], Mutation: [] };
  for (const block of sdl.matchAll(/extend type (Query|Mutation) \{([\s\S]*?)\n    \}/g)) {
    for (const f of block[2].matchAll(/^\s{6}(\w+)[(:]/gm)) roots[block[1]].push(f[1]);
  }
  const rootKeys = [...roots.Query.map((f) => `Query.${f}`), ...roots.Mutation.map((f) => `Mutation.${f}`)];
  assert.ok(rootKeys.length > 0);
  // The gateway also requires a Node.<Type> rule for every node type (node(id) lookups are denied otherwise).
  const nodeKeys = Object.keys(mod.nodes ?? {}).map((t) => `Node.${t}`);
  assert.deepEqual([...rootKeys, ...nodeKeys].sort(), Object.keys(mod.access).sort(), 'access map covers exactly the root fields and node types');
  for (const [k, g] of Object.entries(mod.access)) assert.ok(grants.includes(g), `${k} uses declared grant ${g}`);
  for (const [name, n] of Object.entries(mod.nodes ?? {})) {
    assert.match(sdl, new RegExp(`type ${name} implements Node`), `${name} implements Node`);
    assert.match(n.prefix, /^[a-z][a-z0-9.]*$/);
    assert.equal(typeof n.load, 'function');
  }
}

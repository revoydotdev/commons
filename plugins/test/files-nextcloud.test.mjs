// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNextcloudFiles, UNSUPPORTED } from '../nextcloud/adapters/files-adapter.mjs';
import { startFakeNextcloud } from '../nextcloud/adapters/fake-nextcloud.mjs';
import { runFilesConformance } from '../files/conformance.mjs';
import { FilesError } from '../files/interface.mjs';

test('nextcloud adapter passes the files/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runFilesConformance(t, async () => {
      const fake = await startFakeNextcloud();
      servers.push(fake);
      const spaceId = fake.addFolder({ name: 'Podcast Working Group', groups: ['proj-podcast', 'org-admins'] });
      const service = createNextcloudFiles({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
      return { service, spaceId, groups: ['proj-podcast', 'org-admins'] };
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('nextcloud files adapter declares its gaps and refuses rather than fakes', async () => {
  const fake = await startFakeNextcloud();
  try {
    const spaceId = fake.addFolder({ name: 'F', groups: ['g'], quota: 5000 });
    const s = createNextcloudFiles({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const caps = await s.capabilities();
    assert.deepEqual([caps.share, caps.actorAttribution, caps.createParents], [true, false, false]);
    assert.equal(caps.unsupported.actorAttribution, UNSUPPORTED.actorAttribution);
    await assert.rejects(s.write(spaceId, '/x', 'y', { actor: 'a' }), (e) => e instanceof FilesError && e.code === 'unsupported');
    assert.equal((await s.quota(spaceId)).totalBytes, 5000);
    await s.write(spaceId, '/a.txt', 'abc');
    assert.equal((await s.quota(spaceId)).usedBytes, 3);
  } finally {
    await fake.close();
  }
});

test('nextcloud files adapter reports bad credentials as upstream, without leaking them', async () => {
  const fake = await startFakeNextcloud();
  try {
    const s = createNextcloudFiles({ baseUrl: fake.baseUrl, user: fake.user, password: 'wrong-secret' });
    await assert.rejects(s.listSpaces(), (e) => {
      assert.equal(e.code, 'upstream');
      assert.ok(!String(e.message).includes('wrong-secret'));
      return true;
    });
  } finally {
    await fake.close();
  }
});

test('nextcloud files adapter treats an unreachable server as upstream', async () => {
  const s = createNextcloudFiles({ baseUrl: 'http://127.0.0.1:1', user: 'u', password: 'p' });
  await assert.rejects(s.listSpaces(), (e) => e instanceof FilesError && e.code === 'upstream');
});

import { schemaModule } from '../files/graphql.mjs';
import { checkSchemaModule } from './schema-module-helpers.mjs';

test('files schema module is well-formed and uses the declared grant', () => {
  checkSchemaModule(schemaModule, { grants: ['cap-nextcloud'], types: ['FilesSpace', 'FilesEntry', 'FilesShare', 'FilesContent'], prefix: 'Files' });
});

test('files resolvers hide spaces from non-members and run against the adapter', async () => {
  const fake = await startFakeNextcloud();
  try {
    const mine = fake.addFolder({ name: 'Mine', groups: ['proj-a'] });
    const theirs = fake.addFolder({ name: 'Theirs', groups: ['proj-b'] });
    const provider = createNextcloudFiles({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const r = schemaModule.resolvers({ provider });
    const ctx = { viewer: { id: 'ann', groups: ['proj-a'], isAdmin: false } };
    assert.deepEqual((await r.Query.filesSpaces(null, {}, ctx)).map((s) => s.id), [mine]);
    assert.equal(await r.Query.filesSpace(null, { id: theirs }, ctx), null);
    assert.equal(await schemaModule.nodes.FilesSpace.load(theirs, { provider, ctx }), null);
    await assert.rejects(r.Mutation.filesWrite(null, { spaceId: theirs, path: '/x', text: 'y' }, ctx), { code: 'not_found' });
    const e = await r.Mutation.filesWrite(null, { spaceId: mine, path: '/n.txt', text: 'hi' }, ctx);
    assert.equal(r.FilesEntry.id(e), `${mine}:/n.txt`);
    const read = await r.Query.filesRead(null, { spaceId: mine, path: '/n.txt' }, ctx);
    assert.equal(read.text, 'hi');
    assert.equal(read.base64, Buffer.from('hi').toString('base64'));
    await assert.rejects(r.Mutation.filesWrite(null, { spaceId: mine, path: '/x', text: 'a', base64: 'YQ==' }, ctx), { code: 'validation' });
    const viaNode = await schemaModule.nodes.FilesEntry.load(`${mine}:/n.txt`, { provider, ctx });
    assert.equal(viaNode.name, 'n.txt');
  } finally {
    await fake.close();
  }
});

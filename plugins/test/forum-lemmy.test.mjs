// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLemmyForum, UNSUPPORTED } from '../forum/forum-adapter.mjs';
import { startFakeLemmy } from '../forum/fake-lemmy.mjs';
import { runForumConformance } from '../forum/conformance.mjs';
import { ForumError } from '../forum/interface.mjs';

const make = (fake, extra = {}) => createLemmyForum({ baseUrl: fake.baseUrl, token: fake.token, ...extra });

test('lemmy adapter passes the forum/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runForumConformance(t, async () => {
      const fake = await startFakeLemmy();
      servers.push(fake);
      return { forum: make(fake), members: ['alice', 'bob'], membersOnly: true };
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('lemmy adapter declares what it cannot do, and refuses rather than fakes it', async () => {
  const fake = await startFakeLemmy();
  try {
    const f = make(fake);
    const caps = await f.capabilities();
    assert.equal(caps.actingAs, false);
    assert.equal(caps.reports, false);
    assert.deepEqual(caps.unsupported, UNSUPPORTED);
    await assert.rejects(f.listReports(), (e) => e instanceof ForumError && e.code === 'unsupported');
    const c = await f.createCommunity({ name: 'general', title: 'General' });
    await assert.rejects(
      f.createPost({ communityId: c.id, title: 'Hello there' }, { actor: 'alice' }),
      (e) => e.code === 'unsupported',
    );
    assert.equal(fake.requests.filter((r) => r.method === 'POST' && r.path === '/post').length, 0, 'refused write must not reach Lemmy');
  } finally {
    await fake.close();
  }
});

test('visibility is measured, not read from the flag: an open instance is not members-only', async () => {
  const fake = await startFakeLemmy({ privateInstance: false, federationEnabled: true });
  try {
    const v = await make(fake).visibility();
    assert.deepEqual(v, { membersOnly: false, federation: true, anonymousRead: true });
  } finally {
    await fake.close();
  }
});

test('a bad token is forbidden and no secret appears in errors', async () => {
  const fake = await startFakeLemmy();
  try {
    const f = createLemmyForum({ baseUrl: fake.baseUrl, token: 'wrong-token-value' });
    await assert.rejects(f.listCommunities(), (e) => {
      assert.equal(e.code, 'forbidden');
      assert.ok(!String(e.message).includes('wrong-token-value'));
      return true;
    });
  } finally {
    await fake.close();
  }
});

test('an unreachable forum is an upstream error', async () => {
  const f = createLemmyForum({ baseUrl: 'http://127.0.0.1:1', token: 'x' });
  await assert.rejects(f.listCommunities(), (e) => e.code === 'upstream');
});

test('anonymous probe sends no credentials', async () => {
  const fake = await startFakeLemmy();
  try {
    await make(fake).visibility();
    const probe = fake.requests.find((r) => r.path === '/post/list');
    assert.equal(probe.authed, false);
  } finally {
    await fake.close();
  }
});

test('forum plugin declares federation off by default and every external service with an exit path', async () => {
  const { createForumPlugin } = await import('../forum/plugin.mjs');
  const { validatePluginManifest } = await import('../../packages/core/src/index.mjs');
  const plugin = createForumPlugin();
  assert.deepEqual(validatePluginManifest(plugin).errors, []);
  const svc = plugin.sovereignty.externalServices;
  const fed = svc.find((s) => s.name === 'ActivityPub federation');
  assert.ok(fed);
  assert.equal(fed.optional, true);
  assert.equal(fed.defaultEnabled, false);
  for (const s of svc) {
    assert.ok(s.exitPath.length > 0, s.name);
    assert.equal(typeof s.optional, 'boolean', s.name);
    assert.equal(typeof s.defaultEnabled, 'boolean', s.name);
  }
  assert.match(plugin.sovereignty.exitPath, /pg_dump/);
  assert.equal(plugin.forum, undefined, 'no service without an API URL and token');
});

test('forum plugin exposes a forum/v1 service when given an API URL and token', async () => {
  const { createForumPlugin } = await import('../forum/plugin.mjs');
  const fake = await startFakeLemmy();
  try {
    const plugin = createForumPlugin({ baseUrl: fake.baseUrl, apiToken: fake.token });
    assert.equal((await plugin.forum.visibility()).membersOnly, true);
  } finally {
    await fake.close();
  }
});

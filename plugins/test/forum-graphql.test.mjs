// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { schemaModule } from '../forum/graphql.mjs';
import { createLemmyForum } from '../forum/forum-adapter.mjs';
import { startFakeLemmy } from '../forum/fake-lemmy.mjs';

test('SDL: every declared type is Forum-prefixed and root fields are forum-prefixed', () => {
  const sdl = schemaModule.typeDefs;
  const names = [...sdl.matchAll(/\b(?:type|input|interface|enum)\s+(\w+)/g)].map((m) => m[1]).filter((n) => n !== 'Query' && n !== 'Mutation');
  assert.ok(names.length >= 6);
  for (const n of names) assert.match(n, /^Forum/, n);
  for (const block of sdl.matchAll(/extend type (Query|Mutation) \{([^}]*)\}/g)) {
    for (const f of block[2].matchAll(/^\s*(\w+)/gm)) assert.match(f[1], /^forum/, f[1]);
  }
});

test('access: every root field and node type has a grant, and nothing else is listed', () => {
  const fields = [];
  for (const block of schemaModule.typeDefs.matchAll(/extend type (Query|Mutation) \{([^}]*)\}/g)) {
    for (const f of block[2].matchAll(/^\s*(\w+)/gm)) fields.push(`${block[1]}.${f[1]}`);
  }
  for (const type of Object.keys(schemaModule.nodes ?? {})) fields.push(`Node.${type}`);
  assert.deepEqual(Object.keys(schemaModule.access).sort(), fields.sort());
  for (const grant of Object.values(schemaModule.access)) assert.match(grant, /^cap-/);
  assert.equal(schemaModule.access['Mutation.forumRemovePost'], 'cap-lemmy-moderate');
});

test('resolvers run against the Lemmy adapter backed by the fake', async () => {
  const fake = await startFakeLemmy();
  try {
    const provider = createLemmyForum({ baseUrl: fake.baseUrl, token: fake.token });
    const r = schemaModule.resolvers({ provider });
    const c = await r.Mutation.forumCreateCommunity(null, { input: { name: 'general', title: 'General' } });
    const post = await r.Mutation.forumCreatePost(null, { input: { communityId: c.id, title: 'Hello there', body: 'hi' } });
    const com = await r.Mutation.forumCreateComment(null, { input: { postId: post.id, body: 'first' } });
    assert.equal(com.id.split(":")[0], post.id);

    assert.deepEqual((await r.Query.forumCommunities(null, {})).map((x) => x.name), ['general']);
    assert.equal((await r.Query.forumPosts(null, { communityId: c.id })).length, 1);
    assert.equal((await r.Query.forumPost(null, { id: post.id })).title, 'Hello there');
    assert.equal(await r.Query.forumPost(null, { id: '999999' }), null);
    assert.equal((await r.ForumPost.community(post)).id, c.id);
    const comments = await r.ForumPost.comments(post);
    assert.equal(comments[0].id, com.id);
    assert.equal((await r.Query.forumVisibility(null, {})).membersOnly, true);

    const loaded = await schemaModule.nodes.ForumComment.load(com.id, { provider });
    assert.equal(loaded.body, 'first');
    assert.equal((await schemaModule.nodes.ForumPost.load(post.id, { provider })).id, post.id);
    assert.equal((await schemaModule.nodes.ForumCommunity.load(c.id, { provider })).name, 'general');

    const removed = await r.Mutation.forumRemoveComment(null, { id: com.id });
    assert.deepEqual([removed.removed, removed.body], [true, null]);
    assert.equal((await r.Mutation.forumLockPost(null, { id: post.id, locked: true })).locked, true);
    assert.equal((await r.Mutation.forumRemovePost(null, { id: post.id, reason: 'x' })).removed, true);
  } finally {
    await fake.close();
  }
});

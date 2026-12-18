// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for forum/v1.
 *
 *   import test from 'node:test';
 *   await runForumConformance(test, async () => ({ forum, members, membersOnly }));
 *
 * `t` is node:test's `test` function or a TestContext. `makeProvider` must
 * return a fresh, empty forum every call, either the service itself or
 *   { forum, members?: [usernameA, usernameB], membersOnly?: boolean }
 * `members` are two existing member usernames, needed by the moderator and
 * ban tests. `membersOnly: true` states the fixture is configured as a
 * members-only forum, which makes the gate tests assert it.
 *
 * A test that needs a capability the provider reports as false is skipped with
 * the provider's own stated reason (`capabilities().unsupported[key]`).
 */

import assert from 'node:assert/strict';
import { ForumError, assertForumService } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof ForumError || e?.name === 'ForumError', `expected ForumError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runForumConformance(t, makeProvider) {
  const fresh = async () => {
    const made = await makeProvider();
    const forum = assertForumService(made?.forum ?? made);
    return { forum, members: made?.members ?? null, membersOnly: made?.membersOnly === true };
  };
  const probe = await fresh();
  const caps = await probe.forum.capabilities();

  const run = (name, fn, { needs, members } = {}) => {
    const skipReason =
      needs && !caps[needs]
        ? `${needs} unsupported: ${caps.unsupported?.[needs] ?? 'no reason given'}`
        : members && !probe.members
          ? 'fixture supplied no member usernames'
          : null;
    return t.test(name, skipReason ? { skip: skipReason } : {}, async () => fn(await fresh()));
  };

  const seed = async (forum) => {
    const c = await forum.createCommunity({ name: 'general', title: 'General' });
    const p = await forum.createPost({ communityId: c.id, title: 'First post', body: 'hello **world**' });
    return { c, p };
  };

  await run('capabilities are declared with a reason for every gap', async ({ forum }) => {
    const c = await forum.capabilities();
    for (const k of ['moderation', 'memberLookup', 'actingAs', 'reports']) {
      assert.equal(typeof c[k], 'boolean', `capabilities().${k} must be a boolean`);
      if (!c[k]) assert.ok(c.unsupported?.[k], `capabilities().unsupported.${k} must say why`);
    }
  });

  await run('communities: create, get, list, duplicate name conflicts', async ({ forum }) => {
    const c = await forum.createCommunity({ name: 'general', title: 'General', description: 'All topics', postingRestrictedToMods: true });
    assert.equal(typeof c.id, 'string');
    assert.equal(c.name, 'general');
    assert.equal(c.postingRestrictedToMods, true);
    assert.deepEqual(await forum.getCommunity(c.id), c);
    assert.deepEqual((await forum.listCommunities()).map((x) => x.name), ['general']);
    await rejects(forum.createCommunity({ name: 'general', title: 'Again' }), 'conflict');
    await rejects(forum.getCommunity('999999'), 'not_found');
  });

  await run('communities: invalid input is refused', async ({ forum }) => {
    await rejects(forum.createCommunity({ name: 'Bad Name', title: 'x' }), 'validation');
    await rejects(forum.createCommunity({ name: 'ok_name' }), 'validation');
    await rejects(forum.createCommunity(null), 'validation');
  });

  await run('communities: listing pages through more than one provider page', async ({ forum }) => {
    for (let i = 0; i < 55; i += 1) await forum.createCommunity({ name: `topic_${String(i).padStart(2, '0')}`, title: `Topic ${i}` });
    assert.equal((await forum.listCommunities({ limit: 200 })).length, 55);
    assert.equal((await forum.listCommunities({ limit: 20, page: 3 })).length, 15);
  });

  await run('posts: create, get, list newest first, filter by community', async ({ forum }) => {
    const { c, p } = await seed(forum);
    const other = await forum.createCommunity({ name: 'other', title: 'Other' });
    const p2 = await forum.createPost({ communityId: c.id, title: 'Second post', url: 'https://example.org/a' });
    await forum.createPost({ communityId: other.id, title: 'Elsewhere' });
    assert.equal(p.body, 'hello **world**');
    assert.equal(p2.url, 'https://example.org/a');
    assert.equal(p2.removed, false);
    assert.equal(p2.locked, false);
    assert.deepEqual((await forum.getPost(p.id)).title, 'First post');
    assert.deepEqual((await forum.listPosts({ communityId: c.id })).map((x) => x.id), [p2.id, p.id]);
    assert.equal((await forum.listPosts()).length, 3);
    await rejects(forum.getPost('999999'), 'not_found');
  });

  await run('posts: invalid input is refused', async ({ forum }) => {
    const { c } = await seed(forum);
    await rejects(forum.createPost({ communityId: c.id, title: 'ab' }), 'validation');
    await rejects(forum.createPost({ communityId: c.id, title: 'x'.repeat(201) }), 'validation');
    await rejects(forum.createPost({ communityId: c.id, title: 'Fine title', url: 'javascript:alert(1)' }), 'validation');
    await rejects(forum.createPost({ communityId: c.id, title: 'Fine title', body: 'x'.repeat(50001) }), 'validation');
    await rejects(forum.createPost({ title: 'No community' }), 'validation');
    await rejects(forum.createPost({ communityId: '999999', title: 'Orphan post' }), 'not_found');
  });

  await run('comments: top-level and reply carry parentId, oldest first', async ({ forum }) => {
    const { p } = await seed(forum);
    const a = await forum.createComment({ postId: p.id, body: 'first' });
    const b = await forum.createComment({ postId: p.id, parentId: a.id, body: 'reply' });
    const c = await forum.createComment({ postId: p.id, parentId: b.id, body: 'reply to reply' });
    assert.equal(a.parentId, null);
    assert.equal(b.parentId, a.id);
    const list = await forum.listComments(p.id);
    assert.deepEqual(list.map((x) => [x.id, x.parentId]), [[a.id, null], [b.id, a.id], [c.id, b.id]]);
    assert.equal(list[0].body, 'first');
    assert.equal(list[0].removed, false);
  });

  await run('comments: invalid input and missing targets are refused', async ({ forum }) => {
    const { p } = await seed(forum);
    await rejects(forum.createComment({ postId: p.id, body: '   ' }), 'validation');
    await rejects(forum.createComment({ postId: p.id, body: 'x'.repeat(10001) }), 'validation');
    await rejects(forum.createComment({ postId: '999999', body: 'hi' }), 'not_found');
    await rejects(forum.createComment({ postId: p.id, parentId: '999999', body: 'hi' }), 'not_found');
    await rejects(forum.listComments('999999'), 'not_found');
  });

  await run('actor: attributing a write to another member is refused, not ignored', async ({ forum }) => {
    const c = await forum.capabilities();
    const { p } = await seed(forum);
    if (c.actingAs) {
      const made = await forum.createComment({ postId: p.id, body: 'as someone' }, { actor: 'x' });
      assert.equal(typeof made.id, 'string');
    } else {
      await rejects(forum.createComment({ postId: p.id, body: 'as someone' }, { actor: 'someone' }), 'unsupported');
      await rejects(forum.createPost({ communityId: p.communityId, title: 'As someone' }, { actor: 'someone' }), 'unsupported');
    }
  });

  await run('moderation: removing a post hides it from lists but keeps it readable and flagged', async ({ forum }) => {
    const { c, p } = await seed(forum);
    const removed = await forum.removePost(p.id, { reason: 'off topic' });
    assert.equal(removed.removed, true);
    assert.equal(removed.body, null);
    assert.equal((await forum.getPost(p.id)).removed, true);
    assert.deepEqual(await forum.listPosts({ communityId: c.id }), []);
    await rejects(forum.removePost('999999'), 'not_found');
  }, { needs: 'moderation' });

  await run('moderation: a locked post refuses new comments until unlocked', async ({ forum }) => {
    const { p } = await seed(forum);
    assert.equal((await forum.lockPost(p.id, true)).locked, true);
    await rejects(forum.createComment({ postId: p.id, body: 'too late' }), 'forbidden');
    assert.equal((await forum.lockPost(p.id, false)).locked, false);
    assert.equal((await forum.createComment({ postId: p.id, body: 'now fine' })).body, 'now fine');
  }, { needs: 'moderation' });

  await run('moderation: a removed comment stays in the tree with no body', async ({ forum }) => {
    const { p } = await seed(forum);
    const a = await forum.createComment({ postId: p.id, body: 'bad' });
    const b = await forum.createComment({ postId: p.id, parentId: a.id, body: 'child' });
    assert.equal((await forum.removeComment(a.id)).removed, true);
    const list = await forum.listComments(p.id);
    assert.equal(list.length, 2);
    assert.deepEqual([list[0].removed, list[0].body], [true, null]);
    assert.equal(list[1].id, b.id);
    assert.equal(list[1].parentId, a.id);
  }, { needs: 'moderation' });

  await run('moderation: moderator and ban changes are accepted for known members', async ({ forum, members }) => {
    const { c } = await seed(forum);
    const m = await forum.findMember(members[0]);
    assert.equal(m.username, members[0]);
    await forum.setModerator({ communityId: c.id, memberId: m.id, moderator: true });
    await forum.setModerator({ communityId: c.id, memberId: m.id, moderator: false });
    await forum.banMember({ communityId: c.id, memberId: m.id, banned: true, reason: 'test' });
    await forum.banMember({ communityId: c.id, memberId: m.id, banned: false });
    await rejects(forum.setModerator({ communityId: c.id, memberId: '999999', moderator: true }), 'not_found');
    await rejects(forum.findMember('nobody_like_this'), 'not_found');
  }, { needs: 'moderation', members: true });

  await run('reports: refused explicitly when unsupported', async ({ forum }) => {
    const c = await forum.capabilities();
    if (c.reports) {
      assert.ok(Array.isArray(await forum.listReports()));
    } else {
      await rejects(forum.listReports(), 'unsupported');
    }
  });

  await run('visibility: reports what the forum enforces', async ({ forum, membersOnly }) => {
    const v = await forum.visibility();
    for (const k of ['membersOnly', 'federation', 'anonymousRead']) assert.equal(typeof v[k], 'boolean', k);
    assert.equal(v.membersOnly, !v.anonymousRead || v.membersOnly, 'membersOnly cannot be true while anonymous reads work');
    if (v.anonymousRead) assert.equal(v.membersOnly, false);
    if (membersOnly) {
      assert.equal(v.membersOnly, true, 'fixture is members-only but the provider says otherwise');
      assert.equal(v.anonymousRead, false);
      assert.equal(v.federation, false, 'a members-only forum must not federate');
    }
  });

  await run('export: returns every community, post and comment as plain JSON', async ({ forum }) => {
    const { c, p } = await seed(forum);
    const a = await forum.createComment({ postId: p.id, body: 'kept' });
    const p2 = await forum.createPost({ communityId: c.id, title: 'Second post' });
    const out = await forum.exportAll();
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
    assert.ok(Date.parse(out.exportedAt));
    assert.deepEqual(out.communities.map((x) => x.id), [c.id]);
    assert.deepEqual(out.posts.map((x) => x.id).sort(), [p.id, p2.id].sort());
    assert.deepEqual(out.comments.map((x) => x.id), [a.id]);
  });

  await run('export: removed posts are flagged, not dropped, when the provider can see them', async ({ forum }) => {
    const { p } = await seed(forum);
    await forum.removePost(p.id);
    const out = await forum.exportAll();
    const found = out.posts.find((x) => x.id === p.id);
    assert.ok(found, 'removed post missing from export');
    assert.equal(found.removed, true);
  }, { needs: 'moderation' });
}

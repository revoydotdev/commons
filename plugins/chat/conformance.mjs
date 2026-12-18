// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for chat/v1.
 *
 *   await runChatConformance(test, async () => ({ service, fixture }));
 *
 * `makeProvider` must return a fresh provider seeded with:
 *   fixture = { roomId, name, groups: [..], otherRoomId, callRoomId, callParticipants }
 * `roomId` and `otherRoomId` have no active call and no messages; `callRoomId`
 * has a call in progress with `callParticipants` participants.
 */

import assert from 'node:assert/strict';
import { ChatError, assertChatService, MAX_MESSAGE_CHARS } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof ChatError || e?.name === 'ChatError', `expected ChatError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runChatConformance(t, makeProvider) {
  const fresh = async () => {
    const p = await makeProvider();
    assertChatService(p.service);
    return p;
  };
  const probe = await fresh();
  const caps = await probe.service.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;
  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });

  await sub('lists rooms with the groups they belong to', async () => {
    const { service: s, fixture: f } = await fresh();
    const room = (await s.listRooms()).find((r) => r.id === f.roomId);
    assert.ok(room);
    assert.equal(room.name, f.name);
    assert.deepEqual([...room.groups].sort(), [...f.groups].sort());
    assert.equal((await s.getRoom(f.roomId)).id, f.roomId);
    await rejects(s.getRoom('no-such-room'), 'not_found');
    await rejects(s.listMessages('no-such-room'), 'not_found');
  });

  await sub('an empty room has no messages and no older page', async () => {
    const { service: s, fixture: f } = await fresh();
    assert.deepEqual(await s.listMessages(f.roomId), { messages: [], nextCursor: null });
  });

  await sub('posts a message and reads it back', needs('post'), async () => {
    const { service: s, fixture: f } = await fresh();
    const m = await s.post(f.roomId, 'Hello\nworld <b>not html</b> ✓');
    assert.equal(m.text, 'Hello\nworld <b>not html</b> ✓');
    assert.equal(m.system, false);
    assert.ok(m.id && m.author?.id && m.author.displayName);
    assert.equal(Number.isNaN(Date.parse(m.postedAt)), false);
    const { messages } = await s.listMessages(f.roomId);
    assert.deepEqual(messages.map((x) => x.id), [m.id]);
    assert.equal((await s.listMessages(f.otherRoomId)).messages.length, 0, 'other room untouched');
  });

  await sub('pages backwards, oldest first within a page', needs('post'), async () => {
    const { service: s, fixture: f } = await fresh();
    for (let i = 1; i <= 5; i++) await s.post(f.roomId, `m${i}`);
    const p1 = await s.listMessages(f.roomId, { limit: 2 });
    assert.deepEqual(p1.messages.map((m) => m.text), ['m4', 'm5']);
    assert.ok(p1.nextCursor);
    const p2 = await s.listMessages(f.roomId, { limit: 2, before: p1.nextCursor });
    assert.deepEqual(p2.messages.map((m) => m.text), ['m2', 'm3']);
    const p3 = await s.listMessages(f.roomId, { limit: 2, before: p2.nextCursor });
    assert.deepEqual(p3.messages.map((m) => m.text), ['m1']);
    assert.equal(p3.nextCursor, null);
    const all = await s.listMessages(f.roomId, { limit: 100 });
    assert.deepEqual(all.messages.map((m) => m.text), ['m1', 'm2', 'm3', 'm4', 'm5']);
    assert.equal(all.nextCursor, null);
    await rejects(s.listMessages(f.roomId, { limit: 0 }), 'validation');
    await rejects(s.listMessages(f.roomId, { limit: 101 }), 'validation');
    await rejects(s.listMessages(f.roomId, { before: 'x' }), 'validation');
  });

  await sub('rejects blank, oversized and non-string text, and posts nothing', needs('post'), async () => {
    const { service: s, fixture: f } = await fresh();
    for (const bad of ['', '   \n', 5, null, undefined, 'x'.repeat(MAX_MESSAGE_CHARS + 1)]) await rejects(s.post(f.roomId, bad), 'validation');
    await rejects(s.post('no-such-room', 'hi'), 'not_found');
    assert.deepEqual((await s.listMessages(f.roomId)).messages, []);
  });

  await sub('attributing a post to a member is refused, not dropped, when unsupported', caps.actorAttribution ? { skip: 'provider records the actor' } : needs('post'), async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.post(f.roomId, 'hi', { actor: 'someone' }), 'unsupported');
    assert.deepEqual((await s.listMessages(f.roomId)).messages, []);
  });

  await sub('posting is refused, not faked, when unsupported', caps.post ? { skip: 'provider supports post' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.post(f.roomId, 'hi'), 'unsupported');
  });

  await sub('reports call status without media', needs('callStatus'), async () => {
    const { service: s, fixture: f } = await fresh();
    assert.deepEqual(await s.callStatus(f.roomId), { active: false, startedAt: null, participantCount: 0 });
    const on = await s.callStatus(f.callRoomId);
    assert.equal(on.active, true);
    assert.equal(on.participantCount, f.callParticipants);
    assert.equal(Number.isNaN(Date.parse(on.startedAt)), false);
    await rejects(s.callStatus('no-such-room'), 'not_found');
  });
}

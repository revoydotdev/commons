// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNextcloudChat, UNSUPPORTED } from '../nextcloud/adapters/chat-adapter.mjs';
import { startFakeNextcloud } from '../nextcloud/adapters/fake-nextcloud.mjs';
import { runChatConformance } from '../chat/conformance.mjs';
import { schemaModule } from '../chat/graphql.mjs';
import { checkSchemaModule } from './schema-module-helpers.mjs';

function setup(fake) {
  const roomId = fake.addRoom({ name: 'Podcast Working Group', groups: ['proj-podcast', 'org-admins'] });
  const otherRoomId = fake.addRoom({ name: 'Other', groups: ['proj-other'] });
  const callRoomId = fake.addRoom({ name: 'Live', groups: ['proj-podcast'], hasCall: true, participants: 3 });
  return { roomId, otherRoomId, callRoomId };
}

test('nextcloud chat adapter passes the chat/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runChatConformance(t, async () => {
      const fake = await startFakeNextcloud();
      servers.push(fake);
      const ids = setup(fake);
      const service = createNextcloudChat({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
      return { service, fixture: { ...ids, name: 'Podcast Working Group', groups: ['proj-podcast', 'org-admins'], callParticipants: 3 } };
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('chat adapter declares it cannot post as a member', async () => {
  const fake = await startFakeNextcloud();
  try {
    const { roomId } = setup(fake);
    const s = createNextcloudChat({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const caps = await s.capabilities();
    assert.equal(caps.actorAttribution, false);
    assert.equal(caps.unsupported.actorAttribution, UNSUPPORTED.actorAttribution);
    const m = await s.post(roomId, 'hi');
    assert.equal(m.author.id, fake.user);
  } finally {
    await fake.close();
  }
});

test('chat schema module is well-formed and uses the declared grant', () => {
  checkSchemaModule(schemaModule, { grants: ['cap-nextcloud'], types: ['ChatRoom', 'ChatMessage', 'ChatCallStatus', 'ChatAuthor'], prefix: 'Chat' });
});

test('chat resolvers hide rooms and refuse to post as a member the provider cannot attribute', async () => {
  const fake = await startFakeNextcloud();
  try {
    const { roomId, otherRoomId, callRoomId } = setup(fake);
    const provider = createNextcloudChat({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const r = schemaModule.resolvers({ provider });
    const ctx = { viewer: { id: 'ann', groups: ['proj-podcast'], isAdmin: false } };
    assert.deepEqual((await r.Query.chatRooms(null, {}, ctx)).map((x) => x.id).sort(), [roomId, callRoomId].sort());
    assert.equal(await r.Query.chatRoom(null, { id: otherRoomId }, ctx), null);
    await assert.rejects(r.Mutation.chatPost(null, { roomId: otherRoomId, text: 'x' }, ctx), { code: 'not_found' });
    await assert.rejects(r.Mutation.chatPost(null, { roomId, text: 'x' }, ctx), { code: 'unsupported' });
    assert.equal((await r.ChatRoom.call({ id: callRoomId })).active, true);
    await provider.post(roomId, 'service note');
    const page = await r.ChatRoom.messages({ id: roomId }, {});
    assert.equal(r.ChatMessage.id(page.messages[0]), `${roomId}|${page.messages[0].id}`);
    const node = await schemaModule.nodes.ChatMessage.load(r.ChatMessage.id(page.messages[0]), { provider, ctx });
    assert.equal(node.text, 'service note');
  } finally {
    await fake.close();
  }
});

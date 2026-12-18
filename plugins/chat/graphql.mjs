// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for chat/v1. Plain data: no graphql-js import.
 * `provider` is a chat/v1 service.
 *
 * Grants: every field needs `cap-nextcloud`, the grant the Nextcloud manifest
 * already declares. A room is visible only to a viewer in one of its groups
 * (or a global admin); anything else reads as "not found".
 *
 * `chatPost` is refused outright when the provider cannot attribute a message
 * to the viewer (`actorAttribution` false): posting as a shared service
 * account would put words in a member's mouth. Text and call status only;
 * there is no media.
 */

const visible = (room, viewer) => Boolean(viewer?.isAdmin) || (room.groups ?? []).some((g) => (viewer?.groups ?? []).includes(g));
const nullIfMissing = (e) => {
  if (e?.code === 'not_found') return null;
  throw e;
};
const split = (id) => {
  const i = String(id).indexOf('|');
  if (i < 1) throw Object.assign(new Error('invalid message id'), { code: 'validation' });
  return { roomId: id.slice(0, i), messageId: id.slice(i + 1) };
};

export const schemaModule = {
  interface: 'chat/v1',

  typeDefs: /* GraphQL */ `
    type ChatRoom implements Node {
      id: ID!
      name: String!
      groups: [String!]!
      messages(limit: Int, before: String): ChatMessagePage!
      call: ChatCallStatus!
    }

    type ChatMessage implements Node {
      id: ID!
      roomId: ID!
      author: ChatAuthor!
      text: String!
      postedAt: String!
      system: Boolean!
    }

    type ChatAuthor {
      id: ID!
      displayName: String!
    }

    type ChatMessagePage {
      messages: [ChatMessage!]!
      nextCursor: String
    }

    type ChatCallStatus {
      active: Boolean!
      startedAt: String
      participantCount: Int
    }

    type ChatCapabilities {
      post: Boolean!
      actorAttribution: Boolean!
      callStatus: Boolean!
    }

    extend type Query {
      chatCapabilities: ChatCapabilities!
      chatRooms: [ChatRoom!]!
      chatRoom(id: ID!): ChatRoom
    }

    extend type Mutation {
      chatPost(roomId: ID!, text: String!): ChatMessage!
    }
  `,

  resolvers: ({ provider }) => {
    const load = async (id, ctx) => {
      const r = await provider.getRoom(id).catch(nullIfMissing);
      return r && visible(r, ctx?.viewer) ? r : null;
    };
    const tag = (roomId) => (m) => ({ ...m, roomId });
    return {
      Query: {
        chatCapabilities: () => provider.capabilities(),
        chatRooms: async (_r, _a, ctx) => (await provider.listRooms()).filter((r) => visible(r, ctx.viewer)),
        chatRoom: (_r, a, ctx) => load(a.id, ctx),
      },
      Mutation: {
        chatPost: async (_r, a, ctx) => {
          const room = await load(a.roomId, ctx);
          if (!room) throw Object.assign(new Error('room not found'), { code: 'not_found' });
          const caps = await provider.capabilities();
          if (!caps.actorAttribution) {
            throw Object.assign(new Error(caps.unsupported?.actorAttribution ?? 'this provider cannot post as a member'), { code: 'unsupported' });
          }
          return tag(room.id)(await provider.post(room.id, a.text, { actor: ctx.viewer.id }));
        },
      },
      ChatRoom: {
        messages: async (room, a) => {
          const page = await provider.listMessages(room.id, { limit: a.limit ?? undefined, before: a.before ?? undefined });
          return { messages: page.messages.map(tag(room.id)), nextCursor: page.nextCursor };
        },
        call: (room) => provider.callStatus(room.id),
      },
      ChatMessage: { id: (m) => `${m.roomId}|${m.id}` },
    };
  },

  access: {
    'Query.chatCapabilities': 'cap-nextcloud',
    'Query.chatRooms': 'cap-nextcloud',
    'Query.chatRoom': 'cap-nextcloud',
    'Mutation.chatPost': 'cap-nextcloud',
    'Node.ChatRoom': 'cap-nextcloud', // same grant as reading it by query
    'Node.ChatMessage': 'cap-nextcloud', // same grant as reading it by query
  },

  nodes: {
    ChatRoom: {
      prefix: 'chat.room',
      load: async (localId, { provider, ctx }) => {
        const r = await provider.getRoom(localId).catch(nullIfMissing);
        return r && visible(r, ctx?.viewer) ? r : null;
      },
    },
    ChatMessage: {
      prefix: 'chat.message',
      load: async (localId, { provider, ctx }) => {
        const { roomId, messageId } = split(localId);
        const r = await provider.getRoom(roomId).catch(nullIfMissing);
        if (!r || !visible(r, ctx?.viewer)) return null;
        // chat/v1 has no getMessage; the message is found in the newest page.
        const { messages } = await provider.listMessages(roomId, { limit: 100 });
        const m = messages.find((x) => x.id === messageId);
        return m ? { ...m, roomId } : null;
      },
    },
  },
};

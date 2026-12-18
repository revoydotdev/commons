// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for mail/v1. Plain data: no graphql-js import.
 * `provider` is a mail/v1 service.
 *
 * Grants: every field needs `cap-mail-admin`, the grant the mail manifest
 * declares. The viewer's `id` is the member id the provider's assignments use.
 * On top of the grant:
 *  - mailbox access is per assignment, enforced by the provider with the
 *    viewer as `actor`; this module maps `forbidden` to "not found" so
 *    addresses cannot be probed;
 *  - listserv membership can be read and changed only for the viewer's own
 *    address (the viewer id, when it is an address), except by a global admin.
 *
 * Not exposed: listing the whole listserv (an operator tool), message bodies
 * and attachments (read over IMAP/JMAP).
 */

const hideForbidden = (e) => {
  if (e?.code === 'forbidden') throw Object.assign(new Error('mailbox not found'), { code: 'not_found' });
  throw e;
};
const nullIfMissing = (e) => {
  if (e?.code === 'not_found' || e?.code === 'forbidden') return null;
  throw e;
};
const join = (...p) => p.join('|');
const split = (id) => {
  const i = String(id).indexOf('|');
  if (i < 1) throw Object.assign(new Error('invalid message id'), { code: 'validation' });
  return { mailbox: id.slice(0, i), messageId: id.slice(i + 1) };
};

export const schemaModule = {
  interface: 'mail/v1',

  typeDefs: /* GraphQL */ `
    type MailMailbox implements Node {
      id: ID!
      address: String!
      displayName: String!
      canSend: Boolean!
      assignedTo: [String!]!
      messages(limit: Int, cursor: String): MailMessagePage!
    }

    type MailMessage implements Node {
      id: ID!
      mailbox: String!
      from: String!
      to: [String!]!
      subject: String!
      receivedAt: String!
      seen: Boolean!
      size: Int!
      preview: String!
    }

    type MailMessagePage {
      messages: [MailMessage!]!
      nextCursor: String
    }

    type MailSendResult {
      messageId: String!
      from: String!
      replyTo: String!
    }

    type MailListservStatus {
      address: String!
      subscribed: Boolean!
    }

    type MailCapabilities {
      send: Boolean!
      inbox: Boolean!
      listserv: Boolean!
    }

    input MailMessageInput {
      to: [String!]!
      cc: [String!]
      subject: String!
      text: String!
      html: String
      inReplyTo: String
    }

    extend type Query {
      mailCapabilities: MailCapabilities!
      mailMailboxes: [MailMailbox!]!
      mailMessage(mailbox: String!, id: ID!): MailMessage
      mailListservStatus(address: String): MailListservStatus!
    }

    extend type Mutation {
      mailSend(mailbox: String!, message: MailMessageInput!): MailSendResult!
      mailListservSubscribe(address: String): MailListservStatus!
      mailListservUnsubscribe(address: String): MailListservStatus!
    }
  `,

  resolvers: ({ provider }) => {
    const ownAddress = (address, ctx) => {
      const v = ctx.viewer;
      const target = address ?? v.id;
      if (!v.isAdmin && String(target).toLowerCase() !== String(v.id).toLowerCase()) {
        throw Object.assign(new Error('you can only manage your own listserv subscription'), { code: 'forbidden' });
      }
      return target;
    };
    const tag = (mailbox) => (m) => ({ ...m, mailbox });
    return {
      Query: {
        mailCapabilities: () => provider.capabilities(),
        mailMailboxes: (_r, _a, ctx) => provider.listMailboxes({ assignedTo: ctx.viewer.id }),
        mailMessage: (_r, a, ctx) =>
          provider.getMessage(a.mailbox, a.id, { actor: ctx.viewer.id }).then(tag(a.mailbox.toLowerCase())).catch(nullIfMissing),
        mailListservStatus: async (_r, a, ctx) => provider.listservStatus(ownAddress(a.address, ctx)),
      },
      Mutation: {
        mailSend: (_r, a, ctx) => provider.send(a.mailbox, a.message, { actor: ctx.viewer.id }).catch(hideForbidden),
        mailListservSubscribe: async (_r, a, ctx) => provider.listservSubscribe(ownAddress(a.address, ctx)),
        mailListservUnsubscribe: async (_r, a, ctx) => provider.listservUnsubscribe(ownAddress(a.address, ctx)),
      },
      MailMailbox: {
        id: (m) => m.address,
        messages: async (m, a, ctx) => {
          const page = await provider
            .listMessages(m.address, { actor: ctx.viewer.id, limit: a.limit ?? undefined, cursor: a.cursor ?? undefined })
            .catch(hideForbidden);
          return { messages: page.messages.map(tag(m.address)), nextCursor: page.nextCursor };
        },
      },
      MailMessage: { id: (m) => join(m.mailbox, m.id) },
    };
  },

  access: {
    'Query.mailCapabilities': 'cap-mail-admin',
    'Query.mailMailboxes': 'cap-mail-admin',
    'Query.mailMessage': 'cap-mail-admin',
    'Query.mailListservStatus': 'cap-mail-admin',
    'Mutation.mailSend': 'cap-mail-admin',
    'Mutation.mailListservSubscribe': 'cap-mail-admin',
    'Mutation.mailListservUnsubscribe': 'cap-mail-admin',
    'Node.MailMailbox': 'cap-mail-admin', // same grant as reading it by query
    'Node.MailMessage': 'cap-mail-admin', // same grant as reading it by query
  },

  nodes: {
    MailMailbox: {
      prefix: 'mail.mailbox',
      load: async (localId, { provider, ctx }) => {
        const mine = await provider.listMailboxes({ assignedTo: ctx?.viewer?.id });
        return mine.find((m) => m.address === String(localId).toLowerCase()) ?? null;
      },
    },
    MailMessage: {
      prefix: 'mail.message',
      load: async (localId, { provider, ctx }) => {
        const { mailbox, messageId } = split(localId);
        const m = await provider.getMessage(mailbox, messageId, { actor: ctx?.viewer?.id }).catch(nullIfMissing);
        return m ? { ...m, mailbox: mailbox.toLowerCase() } : null;
      },
    },
  },
};

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for files/v1. Plain data: no graphql-js import.
 * `provider` is a files/v1 service.
 *
 * Grants: every field needs `cap-nextcloud`, the grant the Nextcloud manifest
 * already declares. On top of the grant, a space is visible only to a viewer
 * who is in one of its groups (or a global admin); anything else reads as
 * "not found" so ids cannot be probed.
 *
 * Not exposed on purpose: exportSpace (bulk data, an operator tool). Content
 * over MAX_INLINE_BYTES is refused: mount the space over WebDAV (`davUrl`).
 */

export const MAX_INLINE_BYTES = 5 * 1024 * 1024;

const visible = (space, viewer) =>
  Boolean(viewer?.isAdmin) || (space.groups ?? []).some((g) => (viewer?.groups ?? []).includes(g));

const notFound = (what) => Object.assign(new Error(`${what} not found`), { code: 'not_found' });
const entryId = (e) => `${e.spaceId}:${e.path}`;
const splitEntryId = (id) => {
  const i = String(id).indexOf(':');
  if (i < 1) throw Object.assign(new Error('invalid entry id'), { code: 'validation' });
  return { spaceId: id.slice(0, i), path: id.slice(i + 1) };
};
const nullIfMissing = (e) => {
  if (e?.code === 'not_found') return null;
  throw e;
};

export const schemaModule = {
  interface: 'files/v1',

  typeDefs: /* GraphQL */ `
    type FilesSpace implements Node {
      id: ID!
      name: String!
      groups: [String!]!
      quota: FilesQuota!
      davUrl: String!
      entries(path: String = "/"): [FilesEntry!]!
    }

    type FilesQuota {
      usedBytes: Float!
      totalBytes: Float
    }

    type FilesEntry implements Node {
      id: ID!
      spaceId: ID!
      path: String!
      name: String!
      type: String!
      size: Float!
      modifiedAt: String
      etag: String
      mime: String
      shares: [FilesShare!]!
    }

    type FilesShare {
      id: ID!
      path: String!
      group: String!
      permission: String!
    }

    type FilesContent {
      entry: FilesEntry!
      text: String
      base64: String!
    }

    type FilesCapabilities {
      share: Boolean!
      actorAttribution: Boolean!
      createParents: Boolean!
    }

    input FilesShareInput {
      group: String!
      permission: String!
    }

    extend type Query {
      filesCapabilities: FilesCapabilities!
      filesSpaces: [FilesSpace!]!
      filesSpace(id: ID!): FilesSpace
      filesEntry(spaceId: ID!, path: String!): FilesEntry
      filesRead(spaceId: ID!, path: String!): FilesContent!
    }

    extend type Mutation {
      filesWrite(spaceId: ID!, path: String!, text: String, base64: String): FilesEntry!
      filesMkdir(spaceId: ID!, path: String!): FilesEntry!
      filesMove(spaceId: ID!, from: String!, to: String!, overwrite: Boolean): FilesEntry!
      filesDelete(spaceId: ID!, path: String!): Boolean!
      filesShareToGroup(spaceId: ID!, path: String!, share: FilesShareInput!): FilesShare!
    }
  `,

  resolvers: ({ provider }) => {
    const tag = (spaceId) => (e) => ({ ...e, spaceId });
    const loadSpace = async (id, ctx) => {
      const sp = await provider.getSpace(id).catch(nullIfMissing);
      if (!sp || !visible(sp, ctx?.viewer)) return null;
      return sp;
    };
    const mustSpace = async (id, ctx) => {
      const sp = await loadSpace(id, ctx);
      if (!sp) throw notFound('space');
      return sp;
    };
    return {
      Query: {
        filesCapabilities: () => provider.capabilities(),
        filesSpaces: async (_r, _a, ctx) => {
          const all = await provider.listSpaces(ctx.viewer?.isAdmin ? {} : { groups: ctx.viewer?.groups ?? [] });
          return all.filter((s) => visible(s, ctx.viewer));
        },
        filesSpace: (_r, a, ctx) => loadSpace(a.id, ctx),
        filesEntry: async (_r, a, ctx) => {
          if (!(await loadSpace(a.spaceId, ctx))) return null;
          return provider.stat(a.spaceId, a.path).then(tag(a.spaceId)).catch(nullIfMissing);
        },
        filesRead: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          const entry = await provider.stat(a.spaceId, a.path);
          if (entry.size > MAX_INLINE_BYTES) {
            throw Object.assign(new Error(`file is larger than ${MAX_INLINE_BYTES} bytes; use the WebDAV url`), { code: 'validation' });
          }
          const { data } = await provider.read(a.spaceId, a.path);
          let text = null;
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(data);
          } catch {
            /* binary */
          }
          return { entry: { ...entry, spaceId: a.spaceId }, text, base64: Buffer.from(data).toString('base64') };
        },
      },
      Mutation: {
        filesWrite: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          if ((a.text == null) === (a.base64 == null)) {
            throw Object.assign(new Error('give exactly one of text or base64'), { code: 'validation' });
          }
          const data = a.text != null ? a.text : new Uint8Array(Buffer.from(a.base64, 'base64'));
          if ((typeof data === 'string' ? Buffer.byteLength(data) : data.length) > MAX_INLINE_BYTES) {
            throw Object.assign(new Error(`content is larger than ${MAX_INLINE_BYTES} bytes; use the WebDAV url`), { code: 'validation' });
          }
          return tag(a.spaceId)(await provider.write(a.spaceId, a.path, data));
        },
        filesMkdir: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          return tag(a.spaceId)(await provider.mkdir(a.spaceId, a.path));
        },
        filesMove: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          return tag(a.spaceId)(await provider.move(a.spaceId, a.from, a.to, { overwrite: a.overwrite === true }));
        },
        filesDelete: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          await provider.delete(a.spaceId, a.path);
          return true;
        },
        filesShareToGroup: async (_r, a, ctx) => {
          await mustSpace(a.spaceId, ctx);
          return provider.shareToGroup(a.spaceId, a.path, a.share);
        },
      },
      FilesSpace: {
        quota: (sp) => provider.quota(sp.id),
        davUrl: (sp) => provider.davUrl(sp.id),
        entries: async (sp, a) => (await provider.list(sp.id, a.path ?? '/')).map(tag(sp.id)),
      },
      FilesEntry: {
        id: (e) => entryId(e),
        shares: (e) => provider.listShares(e.spaceId, e.path),
      },
    };
  },

  access: {
    'Query.filesCapabilities': 'cap-nextcloud',
    'Query.filesSpaces': 'cap-nextcloud',
    'Query.filesSpace': 'cap-nextcloud',
    'Query.filesEntry': 'cap-nextcloud',
    'Query.filesRead': 'cap-nextcloud',
    'Mutation.filesWrite': 'cap-nextcloud',
    'Mutation.filesMkdir': 'cap-nextcloud',
    'Mutation.filesMove': 'cap-nextcloud',
    'Mutation.filesDelete': 'cap-nextcloud',
    'Mutation.filesShareToGroup': 'cap-nextcloud',
    'Node.FilesSpace': 'cap-nextcloud', // same grant as reading it by query
    'Node.FilesEntry': 'cap-nextcloud', // same grant as reading it by query
  },

  nodes: {
    FilesSpace: {
      prefix: 'files.space',
      load: async (localId, { provider, ctx }) => {
        const sp = await provider.getSpace(localId).catch(nullIfMissing);
        return sp && visible(sp, ctx?.viewer) ? sp : null;
      },
    },
    FilesEntry: {
      prefix: 'files.entry',
      load: async (localId, { provider, ctx }) => {
        const { spaceId, path } = splitEntryId(localId);
        const sp = await provider.getSpace(spaceId).catch(nullIfMissing);
        if (!sp || !visible(sp, ctx?.viewer)) return null;
        const e = await provider.stat(spaceId, path).catch(nullIfMissing);
        return e ? { ...e, spaceId } : null;
      },
    },
  },
};

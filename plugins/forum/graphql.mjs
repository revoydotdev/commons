// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for forum/v1 (see the gateway section of the design
 * notes). Plain data: no graphql-js import. `provider` is a forum/v1 service.
 *
 * Grants:
 *  - cap-lemmy           read the forum, post and comment (the existing
 *                        member grant that the SSO perimeter already checks)
 *  - cap-lemmy-moderate  moderation and community management. The provider acts
 *                        as one service account, so moderation is never granted
 *                        by the member grant alone. This name is introduced here;
 *                        a deployment that wants the mutations must grant it.
 *
 * Not exposed on purpose: exportAll (bulk data, an operator tool), listReports
 * (unsupported by the Lemmy adapter) and findMember (member lookup is the
 * portal's job).
 *
 * Comment ids are composite, `<postId>:<commentId>`, because forum/v1 has no
 * getComment: a comment can only be loaded through its post.
 */

const first = (n, max = 200) => (n === undefined || n === null ? undefined : Math.min(Math.max(Number(n) | 0, 1), max));

const commentGid = (c) => `${c.postId}:${c.id}`;
const splitCommentId = (id) => {
  const m = /^(\d+|[^:]+):([^:]+)$/.exec(String(id));
  if (!m) throw new Error('invalid comment id');
  return { postId: m[1], commentId: m[2] };
};

export const schemaModule = {
  interface: 'forum/v1',

  typeDefs: /* GraphQL */ `
    type ForumCommunity implements Node {
      id: ID!
      name: String!
      title: String!
      description: String
      postingRestrictedToMods: Boolean!
    }

    type ForumPost implements Node {
      id: ID!
      communityId: ID!
      title: String!
      body: String
      url: String
      authorId: ID!
      published: String!
      removed: Boolean!
      locked: Boolean!
      community: ForumCommunity
      comments: [ForumComment!]!
    }

    type ForumComment implements Node {
      id: ID!
      postId: ID!
      parentId: ID
      body: String
      authorId: ID!
      published: String!
      removed: Boolean!
    }

    type ForumVisibility {
      membersOnly: Boolean!
      federation: Boolean!
      anonymousRead: Boolean!
    }

    input ForumCommunityInput {
      name: String!
      title: String!
      description: String
      postingRestrictedToMods: Boolean
    }

    input ForumPostInput {
      communityId: ID!
      title: String!
      body: String
      url: String
    }

    input ForumCommentInput {
      postId: ID!
      parentId: ID
      body: String!
    }

    extend type Query {
      forumVisibility: ForumVisibility!
      forumCommunities(limit: Int, page: Int): [ForumCommunity!]!
      forumCommunity(id: ID!): ForumCommunity
      forumPosts(communityId: ID, limit: Int, page: Int): [ForumPost!]!
      forumPost(id: ID!): ForumPost
    }

    extend type Mutation {
      forumCreatePost(input: ForumPostInput!): ForumPost!
      forumCreateComment(input: ForumCommentInput!): ForumComment!
      forumCreateCommunity(input: ForumCommunityInput!): ForumCommunity!
      forumRemovePost(id: ID!, reason: String): ForumPost!
      forumLockPost(id: ID!, locked: Boolean!): ForumPost!
      forumRemoveComment(id: ID!, reason: String): ForumComment!
    }
  `,

  resolvers: ({ provider }) => {
    const gqlComment = (c) => ({ ...c, id: commentGid(c) });
    return {
      Query: {
        forumVisibility: () => provider.visibility(),
        forumCommunities: (_r, a) => provider.listCommunities({ limit: first(a.limit), page: first(a.page, 1e6) }),
        forumCommunity: (_r, a) => provider.getCommunity(a.id).catch(notFoundToNull),
        forumPosts: (_r, a) =>
          provider.listPosts({ communityId: a.communityId ?? undefined, limit: first(a.limit), page: first(a.page, 1e6) }),
        forumPost: (_r, a) => provider.getPost(a.id).catch(notFoundToNull),
      },
      Mutation: {
        forumCreatePost: (_r, a) => provider.createPost(a.input),
        forumCreateComment: async (_r, a) => gqlComment(await provider.createComment(a.input)),
        forumCreateCommunity: (_r, a) => provider.createCommunity(a.input),
        forumRemovePost: (_r, a) => provider.removePost(a.id, { reason: a.reason ?? undefined }),
        forumLockPost: (_r, a) => provider.lockPost(a.id, a.locked),
        forumRemoveComment: async (_r, a) =>
          gqlComment(await provider.removeComment(splitCommentId(a.id).commentId, { reason: a.reason ?? undefined })),
      },
      ForumPost: {
        community: (post) => provider.getCommunity(post.communityId).catch(notFoundToNull),
        comments: async (post) => (await provider.listComments(post.id)).map(gqlComment),
      },
    };
  },

  access: {
    'Query.forumVisibility': 'cap-lemmy',
    'Query.forumCommunities': 'cap-lemmy',
    'Query.forumCommunity': 'cap-lemmy',
    'Query.forumPosts': 'cap-lemmy',
    'Query.forumPost': 'cap-lemmy',
    'Mutation.forumCreatePost': 'cap-lemmy',
    'Mutation.forumCreateComment': 'cap-lemmy',
    'Mutation.forumCreateCommunity': 'cap-lemmy-moderate',
    'Mutation.forumRemovePost': 'cap-lemmy-moderate',
    'Mutation.forumLockPost': 'cap-lemmy-moderate',
    'Mutation.forumRemoveComment': 'cap-lemmy-moderate',
    'Node.ForumCommunity': 'cap-lemmy', // same grant as reading it by query
    'Node.ForumPost': 'cap-lemmy', // same grant as reading it by query
    'Node.ForumComment': 'cap-lemmy', // same grant as reading it by query
  },

  nodes: {
    ForumCommunity: {
      prefix: 'forum.community',
      load: (localId, { provider }) => provider.getCommunity(localId).catch(notFoundToNull),
    },
    ForumPost: {
      prefix: 'forum.post',
      load: (localId, { provider }) => provider.getPost(localId).catch(notFoundToNull),
    },
    // The local id of a comment is `<postId>:<commentId>`.
    ForumComment: {
      prefix: 'forum.comment',
      load: async (localId, { provider }) => {
        const { postId, commentId } = splitCommentId(localId);
        const found = (await provider.listComments(postId).catch(notFoundToNull))?.find((c) => c.id === commentId);
        return found ? { ...found, id: commentGid(found) } : null;
      },
    },
  },
};

function notFoundToNull(e) {
  if (e?.code === 'not_found') return null;
  throw e;
}

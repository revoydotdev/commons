// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * forum/v1: a members-only discussion forum that a member network owns.
 *
 * A provider exposes a `forum` service with these async methods:
 *
 *   capabilities()                              -> Capabilities
 *   visibility()                                -> Visibility
 *   listCommunities({ limit?, page? })          -> Community[]
 *   getCommunity(communityId)                   -> Community        (throws not_found)
 *   createCommunity({ name, title, description?, postingRestrictedToMods? })
 *                                               -> Community        (conflict if name taken)
 *   listPosts({ communityId?, limit?, page?, sort? })
 *                                               -> Post[]           (removed and deleted posts excluded)
 *   getPost(postId)                             -> Post             (removed posts are returned, flagged)
 *   createPost({ communityId, title, body?, url? }, opts)
 *                                               -> Post
 *   listComments(postId)                        -> Comment[]        (flat, oldest first, with parentId)
 *   createComment({ postId, parentId?, body }, opts)
 *                                               -> Comment
 *   removePost(postId, { reason? })             -> Post             (needs moderation)
 *   lockPost(postId, locked)                    -> Post             (needs moderation)
 *   removeComment(commentId, { reason? })       -> Comment          (needs moderation)
 *   setModerator({ communityId, memberId, moderator }) -> void      (needs moderation)
 *   banMember({ communityId, memberId, banned, reason? }) -> void   (needs moderation)
 *   findMember(username)                        -> Member           (needs memberLookup)
 *   listReports({ communityId? })               -> Report[]         (needs reports)
 *   exportAll()                                 -> Export
 *
 * opts: { actor?: string } (needs capabilities().actingAs; refused otherwise)
 *
 * Semantics every provider must honour (see conformance.mjs):
 *  - Ids are strings.
 *  - A post title is 3-200 characters, a post body at most 50000, a comment
 *    1-10000, a link http or https. Invalid input throws ForumError('validation').
 *  - A removed comment stays in the tree with `removed: true` and `body: null`.
 *  - visibility() reports what the forum really enforces. A provider must not
 *    report membersOnly: true unless anonymous reads are actually refused.
 *  - exportAll() returns every community, post and comment, removed ones
 *    flagged rather than dropped, as plain JSON-serialisable data.
 *
 * Optional behaviour is declared in `capabilities()`; the conformance suite
 * skips the matching tests, with the provider's stated reason, when a
 * capability is false. A provider refuses an operation it lacks with
 * ForumError('unsupported'). It never fakes one.
 */

export const INTERFACE_ID = 'forum/v1';

export const CAPABILITY_KEYS = Object.freeze(['moderation', 'memberLookup', 'actingAs', 'reports']);

export const LIMITS = Object.freeze({
  communityName: { min: 3, max: 20 },
  postTitle: { min: 3, max: 200 },
  postBody: { max: 50000 },
  commentBody: { min: 1, max: 10000 },
});

/** @typedef {{ moderation: boolean, memberLookup: boolean, actingAs: boolean, reports: boolean, unsupported: Record<string,string> }} Capabilities */
/** @typedef {{ membersOnly: boolean, federation: boolean, anonymousRead: boolean }} Visibility */
/** @typedef {{ id: string, name: string, title: string, description: string|null, postingRestrictedToMods: boolean }} Community */
/** @typedef {{ id: string, communityId: string, title: string, body: string|null, url: string|null, authorId: string, published: string, removed: boolean, locked: boolean }} Post */
/** @typedef {{ id: string, postId: string, parentId: string|null, body: string|null, authorId: string, published: string, removed: boolean }} Comment */

export class ForumError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'forbidden'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'ForumError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function bad(message) {
  return new ForumError('validation', message);
}

function text(value, field, { min = 0, max = Infinity, required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  if (typeof value !== 'string') throw bad(`${field} must be a string`);
  const v = value.trim();
  if (required && v.length < Math.max(min, 1)) throw bad(`${field} must be at least ${Math.max(min, 1)} characters`);
  if (v.length > 0 && v.length < min) throw bad(`${field} must be at least ${min} characters`);
  if (v.length > max) throw bad(`${field} must be at most ${max} characters`);
  return v;
}

function httpUrl(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw bad(`${field} must be a string`);
  let u;
  try {
    u = new URL(value);
  } catch {
    throw bad(`${field} is not a URL`);
  }
  if (!/^https?:$/.test(u.protocol)) throw bad(`${field} must be http or https`);
  return value;
}

export function normalizeCommunityInput(input) {
  if (!input || typeof input !== 'object') throw bad('community must be an object');
  const name = text(input.name, 'name', { ...LIMITS.communityName, required: true });
  if (!/^[a-z0-9_]+$/.test(name)) throw bad('name may contain only lowercase letters, digits and underscores');
  return {
    name,
    title: text(input.title, 'title', { min: 1, max: 100, required: true }),
    description: text(input.description, 'description', { max: 10000 }),
    postingRestrictedToMods: input.postingRestrictedToMods === true,
  };
}

export function normalizePostInput(input) {
  if (!input || typeof input !== 'object') throw bad('post must be an object');
  const communityId = idString(input.communityId, 'communityId');
  return {
    communityId,
    title: text(input.title, 'title', { ...LIMITS.postTitle, required: true }),
    body: text(input.body, 'body', LIMITS.postBody),
    url: httpUrl(input.url, 'url'),
  };
}

export function normalizeCommentInput(input) {
  if (!input || typeof input !== 'object') throw bad('comment must be an object');
  return {
    postId: idString(input.postId, 'postId'),
    parentId: input.parentId === undefined || input.parentId === null ? null : idString(input.parentId, 'parentId'),
    body: text(input.body, 'body', { ...LIMITS.commentBody, required: true }),
  };
}

export function idString(value, field = 'id') {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value === 'string' && value.trim()) return value.trim();
  throw bad(`${field} is required`);
}

export const FORUM_METHODS = Object.freeze([
  'capabilities',
  'visibility',
  'listCommunities',
  'getCommunity',
  'createCommunity',
  'listPosts',
  'getPost',
  'createPost',
  'listComments',
  'createComment',
  'removePost',
  'lockPost',
  'removeComment',
  'setModerator',
  'banMember',
  'findMember',
  'listReports',
  'exportAll',
]);

export function assertForumService(service) {
  for (const m of FORUM_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`forum/v1 service is missing ${m}()`);
  }
  return service;
}

/** Throw the standard refusal for a capability the provider lacks. */
export function refuse(capabilities, key, what) {
  const reason = capabilities?.unsupported?.[key] ?? 'not supported by this provider';
  throw new ForumError('unsupported', `${what}: ${reason}`, { capability: key });
}

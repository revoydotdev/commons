// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * forum/v1 over Lemmy's /api/v3 REST API (0.19.x), for deployments that keep
 * Lemmy as their forum provider.
 *
 *   const forum = createLemmyForum({ baseUrl, token, fetch });
 *
 * `baseUrl` is the loopback Lemmy backend (for example http://127.0.0.1:8536),
 * not the public, SSO-gated origin. `token` is the JWT of one Lemmy account
 * (a service account); every write is made as that account. `fetch` is
 * injected (defaults to globalThis.fetch).
 *
 * What Lemmy's API model cannot do here is declared in capabilities() and
 * refused with ForumError('unsupported'), never faked:
 *  - actingAs: the API acts as the token's account. Passing opts.actor is
 *    refused rather than ignored, so a post is never attributed to the wrong
 *    member.
 *  - reports: Lemmy has a report API; this adapter does not wrap it yet.
 *
 * Unverified against a live Lemmy (tested against a fake only): the
 * `max_depth` value sent when listing comments, the exact error codes Lemmy
 * returns for each refusal (the mapping below keys on `couldnt_find_*`,
 * `*_already_exists`, `not_logged_in`, `locked` and `instance_is_private`),
 * and whether removed posts appear in list results for a moderator account.
 * exportAll() covers what the API returns to the configured account; a
 * Postgres dump is the complete exit (see plugin.mjs sovereignty.exitPath).
 */

import {
  ForumError,
  assertForumService,
  idString,
  normalizeCommentInput,
  normalizeCommunityInput,
  normalizePostInput,
  refuse,
} from './interface.mjs';

const PAGE = 50; // Lemmy's maximum page size
const COMMENT_DEPTH = 50;
const MAX_PAGES = 400; // bound runaway loops: 20000 items per list call

export const UNSUPPORTED = Object.freeze({
  actingAs: 'the Lemmy API acts as the configured service account; per-member attribution is not available',
  reports: 'the Lemmy report API is not wrapped by this adapter',
});

export function createLemmyForum({ baseUrl, token, fetch: fetchImpl } = {}) {
  if (typeof baseUrl !== 'string' || !baseUrl) throw new TypeError('createLemmyForum: baseUrl is required');
  const base = baseUrl.replace(/\/+$/, '');
  const doFetch = fetchImpl ?? globalThis.fetch;
  const caps = Object.freeze({
    moderation: true,
    memberLookup: true,
    actingAs: false,
    reports: false,
    unsupported: UNSUPPORTED,
  });

  function mapError(status, payload) {
    const code = typeof payload?.error === 'string' ? payload.error : '';
    if (status === 401 || code === 'not_logged_in') return new ForumError('forbidden', 'forum refused the service account credentials');
    if (/^couldnt_find_/.test(code)) return new ForumError('not_found', code);
    if (/already_exists|already_taken/.test(code)) return new ForumError('conflict', code);
    if (code === 'locked' || code === 'instance_is_private' || /^not_a_mod|^not_an_admin|banned/.test(code)) {
      return new ForumError('forbidden', code);
    }
    if (status === 400) return new ForumError('validation', code || 'forum rejected the request');
    return new ForumError('upstream', `forum returned HTTP ${status}`);
  }

  async function call(method, path, { query, body, anonymous = false } = {}) {
    const url = new URL(`${base}/api/v3${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const headers = {};
    if (!anonymous && token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ForumError('upstream', 'forum is unreachable');
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (!res.ok) throw mapError(res.status, payload);
    if (payload === null || typeof payload !== 'object') throw new ForumError('upstream', 'forum returned a non-JSON body');
    return payload;
  }

  const toCommunity = (view) => {
    const c = view.community ?? view;
    return {
      id: String(c.id),
      name: c.name,
      title: c.title,
      description: c.description ?? null,
      postingRestrictedToMods: Boolean(c.posting_restricted_to_mods),
    };
  };
  const hiddenCommunity = (view) => Boolean(view.community?.removed || view.community?.deleted);

  const toPost = (view) => {
    const p = view.post ?? view;
    const removed = Boolean(p.removed || p.deleted);
    return {
      id: String(p.id),
      communityId: String(p.community_id),
      title: p.name,
      body: removed ? null : (p.body ?? null),
      url: p.url ?? null,
      authorId: String(p.creator_id),
      published: p.published,
      removed,
      locked: Boolean(p.locked),
    };
  };

  const toComment = (view) => {
    const c = view.comment ?? view;
    const segs = String(c.path ?? '').split('.');
    const removed = Boolean(c.removed || c.deleted);
    return {
      id: String(c.id),
      postId: String(c.post_id),
      parentId: segs.length > 2 ? segs[segs.length - 2] : null,
      body: removed ? null : (c.content ?? ''),
      authorId: String(c.creator_id),
      published: c.published,
      removed,
    };
  };

  /** Page through a Lemmy list endpoint, returning mapped, filtered items. */
  async function collect(path, key, map, { query = {}, keep = () => true, want = Infinity } = {}) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES && out.length < want; page += 1) {
      const res = await call('GET', path, { query: { ...query, limit: PAGE, page } });
      const items = res[key];
      if (!Array.isArray(items)) throw new ForumError('upstream', `forum list response has no ${key}`);
      for (const it of items) if (keep(it)) out.push(map(it));
      if (items.length < PAGE) break;
    }
    return out;
  }

  const window = ({ limit = 20, page = 1 } = {}) => {
    const l = Number(limit);
    const p = Number(page);
    if (!Number.isInteger(l) || l < 1 || l > 200) throw new ForumError('validation', 'limit must be an integer from 1 to 200');
    if (!Number.isInteger(p) || p < 1) throw new ForumError('validation', 'page must be a positive integer');
    return { l, p, from: (p - 1) * l };
  };

  const noActor = (opts, what) => {
    if (opts?.actor !== undefined) refuse(caps, 'actingAs', what);
  };
  const needMod = (what) => {
    if (!caps.moderation) refuse(caps, 'moderation', what);
  };

  const service = {
    async capabilities() {
      return caps;
    },

    async visibility() {
      const site = await call('GET', '/site');
      const local = site?.site_view?.local_site;
      if (!local || typeof local.private_instance !== 'boolean' || typeof local.federation_enabled !== 'boolean') {
        throw new ForumError('upstream', 'forum site settings are unreadable');
      }
      // Do not trust the flag alone: ask the way an anonymous visitor would.
      let anonymousRead = false;
      try {
        const res = await call('GET', '/post/list', { query: { limit: 1 }, anonymous: true });
        anonymousRead = Array.isArray(res.posts);
      } catch (e) {
        if (e.code === 'upstream') throw e;
      }
      return {
        membersOnly: local.private_instance && !anonymousRead,
        federation: local.federation_enabled,
        anonymousRead,
      };
    },

    async listCommunities(opts) {
      const { l, from } = window(opts);
      const all = await collect('/community/list', 'communities', toCommunity, {
        query: { type_: 'Local' },
        keep: (v) => !hiddenCommunity(v),
        want: from + l,
      });
      return all.slice(from, from + l);
    },

    async getCommunity(communityId) {
      const id = idString(communityId, 'communityId');
      const res = await call('GET', '/community', { query: { id } });
      return toCommunity(res.community_view);
    },

    async createCommunity(input) {
      const c = normalizeCommunityInput(input);
      const res = await call('POST', '/community', {
        body: {
          name: c.name,
          title: c.title,
          description: c.description ?? undefined,
          posting_restricted_to_mods: c.postingRestrictedToMods,
        },
      });
      return toCommunity(res.community_view);
    },

    async listPosts({ communityId, limit, page, sort } = {}) {
      const { l, from } = window({ limit, page });
      if (sort !== undefined && sort !== 'new') throw new ForumError('validation', 'only sort "new" is supported');
      const query = { sort: 'New', type_: 'All' };
      if (communityId !== undefined) query.community_id = idString(communityId, 'communityId');
      const all = await collect('/post/list', 'posts', toPost, {
        query,
        keep: (v) => !(v.post.removed || v.post.deleted),
        want: from + l,
      });
      return all.slice(from, from + l);
    },

    async getPost(postId) {
      const res = await call('GET', '/post', { query: { id: idString(postId, 'postId') } });
      return toPost(res.post_view);
    },

    async createPost(input, opts) {
      noActor(opts, 'createPost');
      const p = normalizePostInput(input);
      const res = await call('POST', '/post', {
        body: { name: p.title, community_id: Number(p.communityId), body: p.body ?? undefined, url: p.url ?? undefined },
      });
      return toPost(res.post_view);
    },

    async listComments(postId) {
      return collect('/comment/list', 'comments', toComment, {
        query: { post_id: idString(postId, 'postId'), sort: 'Old', type_: 'All', max_depth: COMMENT_DEPTH },
      });
    },

    async createComment(input, opts) {
      noActor(opts, 'createComment');
      const c = normalizeCommentInput(input);
      const res = await call('POST', '/comment', {
        body: { content: c.body, post_id: Number(c.postId), parent_id: c.parentId === null ? undefined : Number(c.parentId) },
      });
      return toComment(res.comment_view);
    },

    async removePost(postId, { reason } = {}) {
      needMod('removePost');
      const res = await call('POST', '/post/remove', { body: { post_id: Number(idString(postId, 'postId')), removed: true, reason } });
      return toPost(res.post_view);
    },

    async lockPost(postId, locked) {
      needMod('lockPost');
      const res = await call('POST', '/post/lock', { body: { post_id: Number(idString(postId, 'postId')), locked: Boolean(locked) } });
      return toPost(res.post_view);
    },

    async removeComment(commentId, { reason } = {}) {
      needMod('removeComment');
      const res = await call('POST', '/comment/remove', { body: { comment_id: Number(idString(commentId, 'commentId')), removed: true, reason } });
      return toComment(res.comment_view);
    },

    async setModerator({ communityId, memberId, moderator }) {
      needMod('setModerator');
      await call('POST', '/community/mod', {
        body: { community_id: Number(idString(communityId, 'communityId')), person_id: Number(idString(memberId, 'memberId')), added: Boolean(moderator) },
      });
    },

    async banMember({ communityId, memberId, banned, reason }) {
      needMod('banMember');
      await call('POST', '/community/ban_user', {
        body: {
          community_id: Number(idString(communityId, 'communityId')),
          person_id: Number(idString(memberId, 'memberId')),
          ban: Boolean(banned),
          reason,
          remove_data: false,
        },
      });
    },

    async findMember(username) {
      if (typeof username !== 'string' || !username.trim()) throw new ForumError('validation', 'username is required');
      const res = await call('GET', '/user', { query: { username: username.trim() } });
      const p = res?.person_view?.person;
      if (!p) throw new ForumError('upstream', 'forum returned no person');
      return { id: String(p.id), username: p.name };
    },

    async listReports() {
      refuse(caps, 'reports', 'listReports');
    },

    async exportAll() {
      const communities = await collect('/community/list', 'communities', toCommunity, { query: { type_: 'Local' } });
      const posts = await collect('/post/list', 'posts', toPost, { query: { sort: 'New', type_: 'All' } });
      const comments = [];
      for (const p of posts) comments.push(...(await service.listComments(p.id)));
      return { format: 'commons-forum-export/1', exportedAt: new Date().toISOString(), communities, posts, comments };
    },
  };

  return assertForumService(service);
}

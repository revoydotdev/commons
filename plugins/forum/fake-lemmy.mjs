// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * A small fake Lemmy HTTP server (node:http) implementing the 0.19.x /api/v3
 * endpoints the forum adapter uses. For tests only. It is deliberately strict:
 * page sizes above 50, unknown ids, locked posts and anonymous reads on a
 * private instance are refused the way Lemmy refuses them (HTTP 400 with an
 * `{ "error": "<code>" }` body), so adapter bugs show up as failures.
 *
 * It models the shapes the adapter reads, not all of Lemmy.
 */

import { createServer } from 'node:http';

const TOKEN = 'test-token';

export async function startFakeLemmy({
  token = TOKEN,
  privateInstance = true,
  federationEnabled = false,
} = {}) {
  const requests = [];
  const people = new Map([
    [1, { id: 1, name: 'svc_admin' }],
    [2, { id: 2, name: 'alice' }],
    [3, { id: 3, name: 'bob' }],
  ]);
  const communities = new Map();
  const posts = new Map();
  const comments = new Map();
  const mods = new Map(); // communityId -> Set(personId)
  const bans = new Map(); // communityId -> Set(personId)
  let seq = 0;
  const site = { private_instance: privateInstance, federation_enabled: federationEnabled };

  const nextId = () => ++seq;
  const now = () => new Date().toISOString();

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, error, status = 400) => send(res, status, { error });

  function communityView(c) {
    return { community: { ...c }, counts: { subscribers: 0, posts: [...posts.values()].filter((p) => p.community_id === c.id).length } };
  }
  function postView(p) {
    return { post: { ...p }, creator: people.get(p.creator_id), community: communities.get(p.community_id), counts: { comments: 0, score: 0 } };
  }
  function commentView(c) {
    return { comment: { ...c }, creator: people.get(c.creator_id) };
  }

  function page(items, q) {
    const limit = q.get('limit') === null ? 10 : Number(q.get('limit'));
    const pg = q.get('page') === null ? 1 : Number(q.get('page'));
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) return null;
    if (!Number.isInteger(pg) || pg < 1) return null;
    return items.slice((pg - 1) * limit, pg * limit);
  }

  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake.local');
    const path = url.pathname.replace(/^\/api\/v3/, '');
    const q = url.searchParams;
    const auth = req.headers.authorization;
    const authed = auth === `Bearer ${token}`;
    const me = authed ? people.get(1) : null;
    requests.push({ method: req.method, path, authed, query: Object.fromEntries(q) });

    if (!url.pathname.startsWith('/api/v3/')) return fail(res, 'not_found', 404);
    if (auth && !authed) return fail(res, 'not_logged_in', 401);

    const body = req.method === 'GET' ? {} : await readBody(req);
    if (body === null) return fail(res, 'invalid_json');
    const write = req.method !== 'GET';
    if (write && !me) return fail(res, 'not_logged_in', 401);
    if (!write && site.private_instance && !me && path !== '/site') return fail(res, 'instance_is_private');

    // ---- site
    if (req.method === 'GET' && path === '/site') {
      return send(res, 200, { site_view: { local_site: { ...site, registration_mode: 'Open' } } });
    }

    // ---- communities
    if (req.method === 'GET' && path === '/community/list') {
      const all = [...communities.values()].map(communityView);
      const slice = page(all, q);
      return slice ? send(res, 200, { communities: slice }) : fail(res, 'invalid_page');
    }
    if (req.method === 'GET' && path === '/community') {
      const c = communities.get(Number(q.get('id')));
      if (!c) return fail(res, 'couldnt_find_community');
      return send(res, 200, { community_view: communityView(c), moderators: [...(mods.get(c.id) ?? [])].map((id) => ({ moderator: people.get(id) })) });
    }
    if (req.method === 'POST' && path === '/community') {
      const name = String(body.name ?? '');
      if (!/^[a-z0-9_]{3,20}$/.test(name)) return fail(res, 'invalid_community_name');
      if (!body.title) return fail(res, 'community_title_required');
      if ([...communities.values()].some((c) => c.name === name)) return fail(res, 'community_already_exists');
      const c = {
        id: nextId(),
        name,
        title: String(body.title),
        description: body.description ?? null,
        posting_restricted_to_mods: body.posting_restricted_to_mods === true,
        removed: false,
        deleted: false,
      };
      communities.set(c.id, c);
      mods.set(c.id, new Set([1]));
      return send(res, 200, { community_view: communityView(c) });
    }
    if (req.method === 'POST' && path === '/community/mod') {
      const cid = Number(body.community_id);
      if (!communities.has(cid)) return fail(res, 'couldnt_find_community');
      if (!people.has(Number(body.person_id))) return fail(res, 'couldnt_find_person');
      const set = mods.get(cid) ?? new Set();
      if (body.added) set.add(Number(body.person_id));
      else set.delete(Number(body.person_id));
      mods.set(cid, set);
      return send(res, 200, { moderators: [...set].map((id) => ({ moderator: people.get(id) })) });
    }
    if (req.method === 'POST' && path === '/community/ban_user') {
      const cid = Number(body.community_id);
      if (!communities.has(cid)) return fail(res, 'couldnt_find_community');
      if (!people.has(Number(body.person_id))) return fail(res, 'couldnt_find_person');
      const set = bans.get(cid) ?? new Set();
      if (body.ban) set.add(Number(body.person_id));
      else set.delete(Number(body.person_id));
      bans.set(cid, set);
      return send(res, 200, { person_view: { person: people.get(Number(body.person_id)) }, banned: Boolean(body.ban) });
    }

    // ---- members
    if (req.method === 'GET' && path === '/user') {
      const p = [...people.values()].find((x) => x.name === q.get('username'));
      if (!p) return fail(res, 'couldnt_find_person');
      return send(res, 200, { person_view: { person: { ...p } } });
    }

    // ---- posts
    if (req.method === 'GET' && path === '/post/list') {
      let all = [...posts.values()];
      if (q.get('community_id')) all = all.filter((p) => p.community_id === Number(q.get('community_id')));
      all.sort((a, b) => b.id - a.id); // New
      const slice = page(all.map(postView), q);
      return slice ? send(res, 200, { posts: slice }) : fail(res, 'invalid_page');
    }
    if (req.method === 'GET' && path === '/post') {
      const p = posts.get(Number(q.get('id')));
      if (!p) return fail(res, 'couldnt_find_post');
      return send(res, 200, { post_view: postView(p), community_view: communityView(communities.get(p.community_id)) });
    }
    if (req.method === 'POST' && path === '/post') {
      const c = communities.get(Number(body.community_id));
      if (!c) return fail(res, 'couldnt_find_community');
      const title = String(body.name ?? '');
      if (title.length < 3 || title.length > 200) return fail(res, 'invalid_post_title');
      if (String(body.body ?? '').length > 50000) return fail(res, 'invalid_body_field');
      const p = {
        id: nextId(),
        name: title,
        body: body.body ?? null,
        url: body.url ?? null,
        community_id: c.id,
        creator_id: me.id,
        published: now(),
        removed: false,
        deleted: false,
        locked: false,
      };
      posts.set(p.id, p);
      return send(res, 200, { post_view: postView(p) });
    }
    if (req.method === 'POST' && (path === '/post/remove' || path === '/post/lock')) {
      const p = posts.get(Number(body.post_id));
      if (!p) return fail(res, 'couldnt_find_post');
      if (path === '/post/remove') p.removed = Boolean(body.removed);
      else p.locked = Boolean(body.locked);
      return send(res, 200, { post_view: postView(p) });
    }

    // ---- comments
    if (req.method === 'GET' && path === '/comment/list') {
      const pid = Number(q.get('post_id'));
      if (!posts.has(pid)) return fail(res, 'couldnt_find_post');
      const all = [...comments.values()].filter((c) => c.post_id === pid).sort((a, b) => a.id - b.id);
      const slice = page(all.map(commentView), q);
      return slice ? send(res, 200, { comments: slice }) : fail(res, 'invalid_page');
    }
    if (req.method === 'POST' && path === '/comment') {
      const p = posts.get(Number(body.post_id));
      if (!p) return fail(res, 'couldnt_find_post');
      if (p.locked) return fail(res, 'locked');
      const content = String(body.content ?? '');
      if (content.length < 1 || content.length > 10000) return fail(res, 'invalid_comment_content');
      let path0 = '0';
      if (body.parent_id !== undefined && body.parent_id !== null) {
        const parent = comments.get(Number(body.parent_id));
        if (!parent || parent.post_id !== p.id) return fail(res, 'couldnt_find_comment');
        path0 = parent.path;
      }
      const id = nextId();
      const c = { id, content, post_id: p.id, creator_id: me.id, published: now(), removed: false, deleted: false, path: `${path0}.${id}` };
      comments.set(id, c);
      return send(res, 200, { comment_view: commentView(c) });
    }
    if (req.method === 'POST' && path === '/comment/remove') {
      const c = comments.get(Number(body.comment_id));
      if (!c) return fail(res, 'couldnt_find_comment');
      c.removed = Boolean(body.removed);
      return send(res, 200, { comment_view: commentView(c) });
    }

    return fail(res, 'not_found', 404);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    requests,
    site,
    bans,
    mods,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

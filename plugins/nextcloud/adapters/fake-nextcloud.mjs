// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * In-memory Nextcloud stand-in on node:http for adapter tests. It follows the
 * documented shapes of the APIs the platform uses (WebDAV, Groupfolders OCS,
 * files_sharing OCS, provisioning OCS, Deck REST, Collectives OCS, Talk OCS,
 * CalDAV) and nothing else. It is NOT a Nextcloud: it exists so the adapters
 * can be run through the conformance suites. Behaviour not covered by a real
 * instance is listed in each adapter header as "unverified".
 *
 *   const nc = await startFakeNextcloud();
 *   nc.baseUrl, nc.user, nc.password, nc.requests, nc.close()
 *   nc.addUser(uid, groups)  nc.addFolder({ name, groups, quota })
 *   nc.addBoard({ title, stacks: ['Todo','Done'] })  nc.addCollective(name)
 *   nc.addRoom({ name, groups, hasCall })  nc.addCalendar({ uri, name, groups })
 */

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function startFakeNextcloud({ user = 'svc', password = 'app-password' } = {}) {
  const requests = [];
  const users = new Map(); // uid -> Set(groups)
  const folders = new Map(); // id -> { id, mount_point, groups: {g:perm}, quota, tree: Map(path -> node) }
  const shares = [];
  const invites = [];
  const boards = new Map();
  const collectives = [];
  const rooms = new Map();
  const calendars = new Map();
  let seq = 100;
  const nextId = () => ++seq;

  const addUser = (uid, groups = []) => users.set(uid, new Set(groups));
  const addFolder = ({ name, groups = [], quota = -3 }) => {
    const id = nextId();
    folders.set(id, { id, mount_point: name, groups: Object.fromEntries(groups.map((g) => [g, 31])), quota, tree: new Map([['/', { dir: true, mtime: Date.now() }]]) });
    return String(id);
  };
  const addBoard = ({ title, stacks = ['To do', 'Doing', 'Done'] }) => {
    const id = nextId();
    boards.set(id, { id, title, archived: false, stacks: stacks.map((t, i) => ({ id: nextId(), title: t, order: i, cards: [] })) });
    return id;
  };
  const addCollective = (name) => {
    const c = { id: nextId(), name, circleId: `c${nextId()}` };
    collectives.push(c);
    return c.id;
  };
  const addRoom = ({ name, groups = [], hasCall = false, participants = 0 }) => {
    const token = `tok${nextId()}`;
    rooms.set(token, { token, name, groups, hasCall, callStartTime: hasCall ? Math.floor(Date.now() / 1000) : 0, callParticipants: participants, messages: [] });
    return token;
  };
  const addCalendar = ({ uri, name, groups = [] }) => calendars.set(uri, { uri, name, groups, events: new Map() });

  const md5 = (s) => createHash('md5').update(s).digest('hex');
  const parentPath = (p) => (p.lastIndexOf('/') <= 0 ? '/' : p.slice(0, p.lastIndexOf('/')));
  const size = (f) => [...f.tree.values()].reduce((n, x) => n + (x.dir ? 0 : x.data.length), 0);

  const ocs = (res, status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ocs: { meta: { status: status < 300 ? 'ok' : 'failure', statuscode: status, message: status < 300 ? 'OK' : 'error' }, data } }));
  };
  const plain = (res, status, body, headers = {}) => {
    res.writeHead(status, headers);
    res.end(body);
  };
  const jsonOut = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  function propEntry(href, path, node) {
    const dir = node.dir;
    return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>
<d:getlastmodified>${new Date(node.mtime).toUTCString()}</d:getlastmodified>
${dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${node.data.length}</d:getcontentlength><d:getcontenttype>application/octet-stream</d:getcontenttype>`}
<d:getetag>"${md5(path + node.mtime + (dir ? '' : node.data.length))}"</d:getetag>
</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  }

  function handleFiles(req, res, m, body) {
    const mount = decodeURIComponent(m[1]);
    const folder = [...folders.values()].find((f) => f.mount_point === mount);
    if (!folder) return plain(res, 404, 'no such mount');
    const rest = m[2] ? decodeURIComponent(m[2]).replace(/\/+$/, '') : '';
    const path = rest === '' ? '/' : rest;
    const prefix = `/remote.php/dav/files/${user}/${encodeURIComponent(mount)}`;
    const hrefOf = (p) => prefix + (p === '/' ? '' : p.split('/').map(encodeURIComponent).join('/')) + (folder.tree.get(p)?.dir && p !== '/' ? '/' : p === '/' ? '/' : '');
    const t = folder.tree;
    const node = t.get(path);
    switch (req.method) {
      case 'PROPFIND': {
        if (!node) return plain(res, 404, 'not found');
        const depth = req.headers.depth ?? '1';
        const out = [propEntry(hrefOf(path), path, node)];
        if (depth !== '0' && node.dir) {
          for (const [p, n] of t) if (p !== '/' && parentPath(p) === path) out.push(propEntry(hrefOf(p), p, n));
        }
        return plain(res, 207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${out.join('')}</d:multistatus>`, { 'content-type': 'application/xml' });
      }
      case 'GET':
        return node && !node.dir ? plain(res, 200, Buffer.from(node.data)) : plain(res, node ? 405 : 404, 'x');
      case 'PUT': {
        const par = t.get(parentPath(path));
        if (!par || !par.dir) return plain(res, 409, 'parent missing');
        if (node?.dir) return plain(res, 405, 'is a collection');
        t.set(path, { dir: false, data: new Uint8Array(body), mtime: Date.now() });
        return plain(res, node ? 204 : 201, '');
      }
      case 'MKCOL': {
        if (node) return plain(res, 405, 'exists');
        if (!t.get(parentPath(path))?.dir) return plain(res, 409, 'parent missing');
        t.set(path, { dir: true, mtime: Date.now() });
        return plain(res, 201, '');
      }
      case 'DELETE': {
        if (!node) return plain(res, 404, 'x');
        for (const p of [...t.keys()]) if (p === path || p.startsWith(`${path}/`)) t.delete(p);
        return plain(res, 204, '');
      }
      case 'MOVE': {
        if (!node) return plain(res, 404, 'x');
        const dest = new URL(req.headers.destination).pathname;
        if (!dest.startsWith(`${prefix}/`)) return plain(res, 502, 'cross-mount move refused');
        const dpath = decodeURIComponent(dest.slice(prefix.length)).replace(/\/+$/, '');
        if (!t.get(parentPath(dpath))?.dir) return plain(res, 409, 'parent missing');
        const existing = t.get(dpath);
        if (existing && req.headers.overwrite === 'F') return plain(res, 412, 'exists');
        if (existing) for (const p of [...t.keys()]) if (p === dpath || p.startsWith(`${dpath}/`)) t.delete(p);
        for (const [p, n] of [...t]) {
          if (p === path || p.startsWith(`${path}/`)) {
            t.delete(p);
            t.set(dpath + p.slice(path.length), n);
          }
        }
        return plain(res, existing ? 204 : 201, '');
      }
      default:
        return plain(res, 405, 'x');
    }
  }

  function handleCalDav(req, res, m, body, url) {
    const cal = calendars.get(m[1] ?? '');
    const prefix = `/remote.php/dav/calendars/${user}`;
    if (req.method === 'PROPFIND' && !m[1]) {
      const out = [...calendars.values()].map(
        (c) => `<d:response><d:href>${prefix}/${c.uri}/</d:href><d:propstat><d:prop><d:displayname>${xmlEsc(c.name)}</d:displayname><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
<cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
<oc:invite>${c.groups.map((g) => `<oc:user><d:href>principals/groups/${g}</d:href><oc:access><oc:read-write/></oc:access></oc:user>`).join('')}</oc:invite>
</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      );
      return plain(res, 207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:oc="http://owncloud.org/ns">${out.join('')}</d:multistatus>`, { 'content-type': 'application/xml' });
    }
    if (!cal) return plain(res, 404, 'no calendar');
    const uid = m[2] ? decodeURIComponent(m[2]).replace(/\.ics$/, '') : null;
    if (req.method === 'REPORT') {
      const out = [...cal.events.entries()].map(
        ([id, ics]) => `<d:response><d:href>${prefix}/${cal.uri}/${encodeURIComponent(id)}.ics</d:href><d:propstat><d:prop><d:getetag>"${md5(ics)}"</d:getetag><cal:calendar-data>${xmlEsc(ics)}</cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      );
      return plain(res, 207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">${out.join('')}</d:multistatus>`, { 'content-type': 'application/xml' });
    }
    if (!uid) return plain(res, 405, 'x');
    const has = cal.events.has(uid);
    switch (req.method) {
      case 'GET':
        return has ? plain(res, 200, cal.events.get(uid), { 'content-type': 'text/calendar', etag: `"${md5(cal.events.get(uid))}"` }) : plain(res, 404, 'x');
      case 'PUT': {
        if (req.headers['if-none-match'] === '*' && has) return plain(res, 412, 'exists');
        if (req.headers['if-match'] && (!has || req.headers['if-match'] !== `"${md5(cal.events.get(uid))}"`)) return plain(res, 412, 'changed');
        const text = body.toString('utf8');
        if (!/BEGIN:VEVENT/.test(text) || !/UID:/.test(text)) return plain(res, 400, 'not an event');
        cal.events.set(uid, text);
        for (const a of text.replace(/\r?\n[ \t]/g, '').matchAll(/^ATTENDEE[^:\r\n]*:mailto:(\S+)/gim)) invites.push({ eventId: uid, email: a[1].toLowerCase() });
        return plain(res, has ? 204 : 201, '');
      }
      case 'DELETE':
        if (!has) return plain(res, 404, 'x');
        cal.events.delete(uid);
        return plain(res, 204, '');
      default:
        return plain(res, 405, 'x');
    }
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: { ...req.headers, authorization: '<redacted>' }, body: body.length < 4096 ? body.toString('utf8') : `<${body.length} bytes>` });
    const expected = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    if (req.headers.authorization !== expected) return plain(res, 401, 'unauthorised');
    const p = url.pathname;
    let m;
    const asJson = () => (body.length ? JSON.parse(body.toString('utf8')) : {});
    try {
      if ((m = p.match(new RegExp(`^/remote\\.php/dav/files/${user}/([^/]+)(/.*)?$`)))) return handleFiles(req, res, m, body);
      if ((m = p.match(new RegExp(`^/remote\\.php/dav/calendars/${user}/?(?:([^/]+)/?(?:([^/]+))?)?$`)))) return handleCalDav(req, res, m, body, url);

      if (p === '/ocs/v2.php/apps/groupfolders/folders' && req.method === 'GET') {
        return ocs(res, 200, Object.fromEntries([...folders.values()].map((f) => [f.id, { id: f.id, mount_point: f.mount_point, groups: f.groups, quota: f.quota, size: size(f), acl: false }])));
      }
      if (p === '/ocs/v2.php/apps/files_sharing/api/v1/shares') {
        if (req.method === 'POST') {
          const b = asJson();
          const [, mount, ...rest] = b.path.split('/');
          const f = [...folders.values()].find((x) => x.mount_point === mount);
          const sub = rest.length ? `/${rest.join('/')}` : '/';
          if (!f || !f.tree.has(sub)) return ocs(res, 404, null);
          if (b.shareType !== 1 || ![1, 15].includes(b.permissions)) return ocs(res, 400, null);
          const s = { id: nextId(), path: b.path, share_type: 1, share_with: b.shareWith, permissions: b.permissions };
          shares.push(s);
          return ocs(res, 200, s);
        }
        if (req.method === 'GET') return ocs(res, 200, shares.filter((s) => s.path === url.searchParams.get('path')));
      }
      if (p === '/ocs/v2.php/cloud/groups' && req.method === 'GET') {
        const search = url.searchParams.get('search') ?? '';
        const all = new Set([...users.values()].flatMap((gs) => [...gs]));
        return ocs(res, 200, { groups: [...all].filter((g) => g.includes(search)).sort() });
      }
      if ((m = p.match(/^\/ocs\/v2\.php\/cloud\/users\/([^/]+)\/groups$/))) {
        const u = users.get(decodeURIComponent(m[1]));
        return u ? ocs(res, 200, { groups: [...u] }) : ocs(res, 404, null);
      }
      if ((m = p.match(/^\/ocs\/v2\.php\/cloud\/groups\/([^/]+)$/))) {
        const g = decodeURIComponent(m[1]);
        if (![...users.values()].some((gs) => gs.has(g))) return ocs(res, 404, null);
        return ocs(res, 200, { users: [...users].filter(([, gs]) => gs.has(g)).map(([u]) => u) });
      }
      if (p === '/ocs/v2.php/apps/collectives/api/v1.0/collectives') return ocs(res, 200, { collectives: collectives.map((c) => ({ id: c.id, name: c.name, circleId: c.circleId })) });

      if (p === '/index.php/apps/deck/api/v1.1/boards' && req.method === 'GET') {
        return jsonOut(res, 200, [...boards.values()].map((b) => ({ id: b.id, title: b.title, archived: b.archived, deletedAt: 0 })));
      }
      if ((m = p.match(/^\/index\.php\/apps\/deck\/api\/v1\.1\/boards\/(\d+)(\/.*)?$/))) {
        const b = boards.get(Number(m[1]));
        if (!b) return jsonOut(res, 404, { message: 'Board not found' });
        const rest = m[2] ?? '';
        if (rest === '/stacks' && req.method === 'GET') return jsonOut(res, 200, b.stacks.map((s) => ({ ...s, cards: s.cards.filter((c) => !c.archived) })));
        let mm;
        if ((mm = rest.match(/^\/stacks\/(\d+)\/cards$/)) && req.method === 'POST') {
          const s = b.stacks.find((x) => x.id === Number(mm[1]));
          if (!s) return jsonOut(res, 404, { message: 'Stack not found' });
          const d = asJson();
          if (typeof d.title !== 'string' || !d.title) return jsonOut(res, 400, { message: 'title required' });
          const c = { id: nextId(), title: d.title, description: d.description ?? '', order: s.cards.length, duedate: d.duedate ?? null, archived: false, stackId: s.id };
          s.cards.push(c);
          return jsonOut(res, 200, c);
        }
        if ((mm = rest.match(/^\/stacks\/(\d+)\/cards\/(\d+)(\/reorder)?$/))) {
          const s = b.stacks.find((x) => x.id === Number(mm[1]));
          const c = s?.cards.find((x) => x.id === Number(mm[2]));
          if (!c) return jsonOut(res, 404, { message: 'Card not found' });
          if (req.method === 'DELETE') {
            s.cards.splice(s.cards.indexOf(c), 1);
            return jsonOut(res, 200, c);
          }
          if (mm[3] && req.method === 'PUT') {
            const d = asJson();
            const dest = b.stacks.find((x) => x.id === Number(d.stackId));
            if (!dest) return jsonOut(res, 404, { message: 'Stack not found' });
            s.cards.splice(s.cards.indexOf(c), 1);
            const at = Math.max(0, Math.min(Number(d.order ?? dest.cards.length), dest.cards.length));
            dest.cards.splice(at, 0, c);
            dest.cards.forEach((x, i) => { x.order = i; x.stackId = dest.id; });
            return jsonOut(res, 200, [...dest.cards]);
          }
          if (req.method === 'PUT') {
            const d = asJson();
            Object.assign(c, Object.fromEntries(['title', 'description', 'duedate'].filter((k) => k in d).map((k) => [k, d[k]])));
            return jsonOut(res, 200, c);
          }
        }
      }

      if (p === '/ocs/v2.php/apps/spreed/api/v4/room' && req.method === 'GET') {
        return ocs(res, 200, [...rooms.values()].map((r) => ({ token: r.token, name: r.name, displayName: r.name, type: 2, hasCall: r.hasCall, callStartTime: r.callStartTime })));
      }
      if ((m = p.match(/^\/ocs\/v2\.php\/apps\/spreed\/api\/v4\/room\/([^/]+)\/participants$/))) {
        const r = rooms.get(m[1]);
        return r ? ocs(res, 200, r.groups.map((g) => ({ actorType: 'groups', actorId: g }))) : ocs(res, 404, null);
      }
      if ((m = p.match(/^\/ocs\/v2\.php\/apps\/spreed\/api\/v4\/call\/([^/]+)$/))) {
        const r = rooms.get(m[1]);
        return r ? ocs(res, 200, Array.from({ length: r.callParticipants }, (_, i) => ({ actorId: `u${i}` }))) : ocs(res, 404, null);
      }
      if ((m = p.match(/^\/ocs\/v2\.php\/apps\/spreed\/api\/v1\/chat\/([^/]+)$/))) {
        const r = rooms.get(m[1]);
        if (!r) return ocs(res, 404, null);
        if (req.method === 'GET') {
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 200);
          const before = Number(url.searchParams.get('lastKnownMessageId') ?? Infinity);
          const older = r.messages.filter((x) => x.id < before).sort((a, b) => b.id - a.id).slice(0, limit);
          return older.length ? ocs(res, 200, older) : plain(res, 304, '');
        }
        if (req.method === 'POST') {
          const d = asJson();
          if (typeof d.message !== 'string' || !d.message.trim()) return ocs(res, 400, null);
          if (d.message.length > 32000) return ocs(res, 413, null);
          const msg = { id: nextId(), actorType: 'users', actorId: user, actorDisplayName: user, message: d.message, timestamp: Math.floor(Date.now() / 1000), messageType: 'comment', systemMessage: '' };
          r.messages.push(msg);
          return ocs(res, 201, msg);
        }
      }
      return plain(res, 404, `fake-nextcloud: no route for ${req.method} ${p}`);
    } catch (e) {
      return plain(res, 500, `fake-nextcloud error: ${e.message}`);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    user,
    password,
    requests,
    addUser, addFolder, addBoard, addCollective, addRoom, addCalendar,
    invites,
    state: { users, folders, boards, rooms, calendars, shares },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

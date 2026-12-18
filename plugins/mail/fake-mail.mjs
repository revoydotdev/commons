// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Test doubles for the mail adapter: in-memory ports plus a node:http server
 * that speaks the small slice of JMAP (session, Email/query, Email/get with a
 * result reference) and Mailgun's `POST /v3/{domain}/messages` the adapter uses.
 * Not a mail server.
 */

import { createServer } from 'node:http';

export function createMemoryPorts({ mailboxes = [], listservSeed = [] } = {}) {
  const tokens = new Map();
  const subs = new Set(listservSeed.map((a) => a.toLowerCase()));
  return {
    assignments: { list: async () => mailboxes.map((m) => ({ ...m, members: [...m.members] })) },
    relayStore: {
      save: async (t, v) => void tokens.set(t, v),
      find: async (t) => tokens.get(t) ?? null,
    },
    listserv: {
      list: async () => [...subs],
      add: async (a) => void subs.add(a.toLowerCase()),
      remove: async (a) => void subs.delete(a.toLowerCase()),
    },
  };
}

export async function startFakeMailServer({ token = 'jmap-token', apiKey = 'mg-key', domain = 'mg.example.org' } = {}) {
  const accounts = new Map(); // accountId -> { name, emails: [] }
  const sent = [];
  const requests = [];
  let seq = 0;
  let failSend = false;

  const addAccount = (address) => {
    const id = `acc${++seq}`;
    accounts.set(id, { name: address, emails: [] });
    return id;
  };
  const addEmail = (address, { from, to = [address], subject, receivedAt, seen = false, preview = '' }) => {
    const acc = [...accounts.values()].find((a) => a.name === address);
    acc.emails.push({
      id: `m${++seq}`,
      from: [{ name: '', email: from }],
      to: to.map((email) => ({ email })),
      subject,
      receivedAt,
      keywords: seen ? { $seen: true } : {},
      size: 100 + subject.length,
      preview: preview || `${subject} (preview)`,
    });
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    requests.push({ method: req.method, path: url.pathname });
    const out = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const base = `http://${req.headers.host}`;

    if (url.pathname === '/.well-known/jmap') {
      if (req.headers.authorization !== `Bearer ${token}`) return out(401, { error: 'unauthorised' });
      return out(200, {
        apiUrl: `${base}/jmap/`,
        accounts: Object.fromEntries([...accounts].map(([id, a]) => [id, { name: a.name, isPersonal: false }])),
        capabilities: {},
      });
    }
    if (url.pathname === '/jmap/' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${token}`) return out(401, { error: 'unauthorised' });
      const { methodCalls } = JSON.parse(raw);
      const results = {};
      const responses = [];
      for (const [name, args, cid] of methodCalls) {
        const acc = accounts.get(args.accountId);
        if (!acc) {
          responses.push(['error', { type: 'accountNotFound' }, cid]);
          continue;
        }
        let r;
        if (name === 'Email/query') {
          const sorted = [...acc.emails].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
          const pos = args.position ?? 0;
          const ids = sorted.slice(pos, pos + (args.limit ?? 25)).map((e) => e.id);
          r = { accountId: args.accountId, ids, position: pos, total: args.calculateTotal ? sorted.length : undefined };
        } else if (name === 'Email/get') {
          let ids = args.ids;
          if (args['#ids']) {
            const ref = results[args['#ids'].resultOf];
            ids = ref.ids;
          }
          const list = ids.map((id) => acc.emails.find((e) => e.id === id)).filter(Boolean).map((e) => Object.fromEntries(args.properties.map((p) => [p, e[p]])));
          r = { accountId: args.accountId, list, notFound: ids.filter((id) => !acc.emails.some((e) => e.id === id)) };
        } else {
          responses.push(['error', { type: 'unknownMethod' }, cid]);
          continue;
        }
        results[cid] = r;
        responses.push([name, r, cid]);
      }
      return out(200, { methodResponses: responses, sessionState: 's' });
    }
    let m;
    if ((m = url.pathname.match(/^\/v3\/([^/]+)\/messages$/)) && req.method === 'POST') {
      if (req.headers.authorization !== `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`) return out(401, { message: 'Forbidden' });
      if (decodeURIComponent(m[1]) !== domain) return out(404, { message: 'Domain not found' });
      if (failSend) return out(500, { message: 'boom' });
      const p = new URLSearchParams(raw);
      sent.push({
        from: p.get('from'),
        to: p.getAll('to'),
        cc: p.getAll('cc'),
        subject: p.get('subject'),
        text: p.get('text'),
        replyTo: p.get('h:Reply-To'),
        inReplyTo: p.get('h:In-Reply-To'),
      });
      return out(200, { id: `<${++seq}.queued@${domain}>`, message: 'Queued. Thank you.' });
    }
    return out(404, { error: `fake-mail: no route for ${req.method} ${url.pathname}` });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    apiKey,
    domain,
    sent,
    requests,
    addAccount,
    addEmail,
    setFailSend: (v) => { failSend = v; },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

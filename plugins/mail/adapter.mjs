// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * mail/v1 over the pieces the mail plugin already describes: the Stalwart mail
 * server for stored mail (JMAP, read-only), the configured outbound transport
 * (Mailgun HTTP API) for sending, and the reply-relay address format owned by
 * `createMailPlugin().buildReplyAddress / parseReplyAddress`.
 *
 *   const mail = createMailAdapter({
 *     relayDomain: 'mail.example.org',
 *     assignments,                         // port, see below
 *     relayStore,                          // port
 *     listserv,                            // port, optional
 *     jmap:    { baseUrl, token },         // optional: no inbox without it
 *     mailgun: { apiKey, domain, baseUrl? }, // optional: no send without it
 *     fetch,
 *   });
 *
 * Ports (the portal's own tables; this repo ships in-memory versions in
 * fake-mail.mjs, and the portal wires database-backed ones):
 *   assignments.list()               -> [{ address, displayName, canSend, members: string[] }]
 *   relayStore.save(token, { mailbox, sender })   relayStore.find(token) -> { mailbox, sender } | null
 *   listserv.list() -> string[]   listserv.add(address)   listserv.remove(address)
 *
 * The hosted relay is Mailgun, already declared in the mail plugin's
 * sovereignty block (optional, off by default); this adapter adds no new
 * external service. Capabilities are false for any piece that is not wired,
 * and the matching methods refuse with `unsupported`.
 *
 * Unverified against a live Stalwart / Mailgun (tested against a fake that
 * follows the JMAP core+mail and Mailgun messages API shapes): that the
 * service token can open shared-mailbox accounts as JMAP accounts, and
 * Mailgun's acceptance of urlencoded bodies with `h:` headers.
 */

import { randomBytes } from 'node:crypto';
import { createMailPlugin } from './plugin.mjs';
import { MailError, normalizeAddress, normalizeMessage, requireActor } from './interface.mjs';

export const UNSUPPORTED = Object.freeze({
  send: 'no outbound transport is configured for this adapter',
  inbox: 'no JMAP endpoint is configured for this adapter',
  listserv: 'no listserv store is configured for this adapter',
});

const JMAP_USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'];
const MAX_PAGE = 100;

export function createMailAdapter(config = {}) {
  const { assignments, relayStore, jmap, mailgun, listserv } = config;
  const doFetch = config.fetch ?? globalThis.fetch;
  if (!assignments || typeof assignments.list !== 'function') throw new TypeError('createMailAdapter needs an assignments port');
  if (!config.relayDomain) throw new TypeError('createMailAdapter needs relayDomain');
  if (typeof doFetch !== 'function') throw new TypeError('no fetch available; inject config.fetch');
  const plugin = createMailPlugin({ relayDomain: config.relayDomain });
  const can = { send: Boolean(mailgun && relayStore), inbox: Boolean(jmap), listserv: Boolean(listserv) };
  const refuse = (k) => new MailError('unsupported', UNSUPPORTED[k]);

  async function http(url, init, what) {
    let res;
    try {
      res = await doFetch(url, init);
    } catch (e) {
      throw new MailError('upstream', `${what} unreachable: ${e?.message ?? e}`);
    }
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new MailError('upstream', `${what} refused the service credentials (${res.status})`);
      throw new MailError('upstream', `${what} answered ${res.status}`);
    }
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      throw new MailError('upstream', `${what} returned a non-JSON body`);
    }
  }

  async function mailboxFor(address, actor) {
    const addr = normalizeAddress(address, 'mailbox');
    const box = (await assignments.list()).find((m) => m.address.toLowerCase() === addr);
    if (!box) throw new MailError('not_found', `mailbox ${addr} not found`);
    if (!box.members.includes(actor)) throw new MailError('forbidden', `${actor} is not assigned to ${addr}`);
    return { ...box, address: addr };
  }

  let session;
  async function jmapSession() {
    if (!session) {
      session = await http(`${jmap.baseUrl.replace(/\/+$/, '')}/.well-known/jmap`, { headers: { authorization: `Bearer ${jmap.token}`, accept: 'application/json' } }, 'JMAP session');
    }
    return session;
  }
  async function jmapCall(methodCalls) {
    const s = await jmapSession();
    const out = await http(
      s.apiUrl,
      { method: 'POST', headers: { authorization: `Bearer ${jmap.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ using: JMAP_USING, methodCalls }) },
      'JMAP',
    );
    for (const [name, args] of out.methodResponses ?? []) {
      if (name === 'error') throw new MailError('upstream', `JMAP error: ${args?.type ?? 'unknown'}`);
    }
    return out.methodResponses ?? [];
  }
  async function accountId(address) {
    const s = await jmapSession();
    const hit = Object.entries(s.accounts ?? {}).find(([, a]) => String(a.name).toLowerCase() === address);
    if (!hit) throw new MailError('upstream', `mailbox ${address} has no JMAP account`);
    return hit[0];
  }

  const toMeta = (e) => ({
    id: String(e.id),
    from: e.from?.[0]?.email?.toLowerCase() ?? '',
    to: (e.to ?? []).map((a) => String(a.email).toLowerCase()),
    subject: e.subject ?? '',
    receivedAt: new Date(e.receivedAt).toISOString(),
    seen: Boolean(e.keywords?.$seen),
    size: Number(e.size ?? 0),
    preview: e.preview ?? '',
  });
  const PROPS = ['id', 'from', 'to', 'subject', 'receivedAt', 'keywords', 'size', 'preview'];

  const service = {
    async capabilities() {
      return {
        send: can.send,
        inbox: can.inbox,
        listserv: can.listserv,
        unsupported: Object.fromEntries(Object.entries(can).filter(([, v]) => !v).map(([k]) => [k, UNSUPPORTED[k]])),
      };
    },

    async listMailboxes({ assignedTo } = {}) {
      const all = await assignments.list();
      return all
        .filter((m) => assignedTo === undefined || m.members.includes(assignedTo))
        .map((m) => ({ address: m.address.toLowerCase(), displayName: m.displayName ?? m.address, canSend: Boolean(m.canSend), assignedTo: [...m.members] }));
    },

    async send(mailbox, message, opts = {}) {
      if (!can.send) throw refuse('send');
      const actor = requireActor(opts);
      const box = await mailboxFor(mailbox, actor);
      if (!box.canSend) throw new MailError('forbidden', `${box.address} is not allowed to send`);
      const msg = normalizeMessage(message);
      const token = randomBytes(18).toString('base64url');
      const replyTo = plugin.buildReplyAddress(token);
      const form = new URLSearchParams();
      form.set('from', box.address);
      for (const a of msg.to) form.append('to', a);
      for (const a of msg.cc) form.append('cc', a);
      form.set('subject', msg.subject);
      form.set('text', msg.text);
      if (msg.html !== undefined) form.set('html', msg.html);
      form.set('h:Reply-To', replyTo);
      if (msg.inReplyTo) form.set('h:In-Reply-To', msg.inReplyTo);
      // Record the mapping before sending: a reply can never arrive for a token we did not store.
      await relayStore.save(token, { mailbox: box.address, sender: actor });
      const base = (mailgun.baseUrl ?? 'https://api.mailgun.net').replace(/\/+$/, '');
      const sent = await http(
        `${base}/v3/${encodeURIComponent(mailgun.domain)}/messages`,
        { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`api:${mailgun.apiKey}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() },
        'Mailgun',
      );
      return { messageId: String(sent?.id ?? ''), from: box.address, replyTo };
    },

    async resolveReply(address) {
      if (!can.send) throw refuse('send');
      const token = plugin.parseReplyAddress(address);
      if (!token) return null;
      const hit = await relayStore.find(token);
      return hit ? { mailbox: hit.mailbox, sender: hit.sender } : null;
    },

    async listMessages(mailbox, opts = {}) {
      if (!can.inbox) throw refuse('inbox');
      const actor = requireActor(opts);
      const limit = opts.limit === undefined ? 25 : opts.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new MailError('validation', `limit must be 1..${MAX_PAGE}`);
      let position = 0;
      if (opts.cursor !== undefined && opts.cursor !== null) {
        if (!/^\d{1,9}$/.test(String(opts.cursor))) throw new MailError('validation', 'cursor is not valid');
        position = Number(opts.cursor);
      }
      const box = await mailboxFor(mailbox, actor);
      const acc = await accountId(box.address);
      const res = await jmapCall([
        ['Email/query', { accountId: acc, sort: [{ property: 'receivedAt', isAscending: false }], position, limit, calculateTotal: true }, 'q'],
        ['Email/get', { accountId: acc, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: PROPS }, 'g'],
      ]);
      const q = res.find(([, , id]) => id === 'q')?.[1] ?? {};
      const g = res.find(([, , id]) => id === 'g')?.[1] ?? {};
      const messages = (g.list ?? []).map(toMeta);
      const next = position + messages.length;
      return { messages, nextCursor: typeof q.total === 'number' && next < q.total ? String(next) : null };
    },

    async getMessage(mailbox, messageId, opts = {}) {
      if (!can.inbox) throw refuse('inbox');
      const actor = requireActor(opts);
      if (typeof messageId !== 'string' || !messageId) throw new MailError('validation', 'messageId is required');
      const box = await mailboxFor(mailbox, actor);
      const acc = await accountId(box.address);
      const res = await jmapCall([['Email/get', { accountId: acc, ids: [messageId], properties: PROPS }, 'g']]);
      const e = res[0]?.[1]?.list?.[0];
      if (!e) throw new MailError('not_found', `message ${messageId} not found`);
      return toMeta(e);
    },

    async listservMembers() {
      if (!can.listserv) throw refuse('listserv');
      return [...new Set((await listserv.list()).map((a) => a.toLowerCase()))].sort().map((address) => ({ address }));
    },
    async listservStatus(address) {
      if (!can.listserv) throw refuse('listserv');
      const a = normalizeAddress(address);
      return { address: a, subscribed: (await listserv.list()).some((x) => x.toLowerCase() === a) };
    },
    async listservSubscribe(address) {
      if (!can.listserv) throw refuse('listserv');
      const a = normalizeAddress(address);
      await listserv.add(a);
      return { address: a, subscribed: true };
    },
    async listservUnsubscribe(address) {
      if (!can.listserv) throw refuse('listserv');
      const a = normalizeAddress(address);
      await listserv.remove(a);
      return { address: a, subscribed: false };
    },
  };
  return service;
}

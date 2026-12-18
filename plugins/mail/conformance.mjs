// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for mail/v1.
 *
 *   await runMailConformance(test, async () => ({ service, fixture }));
 *
 * `makeProvider` must return a fresh provider seeded with this fixture:
 *
 *   fixture = {
 *     relayDomain,                                    // domain of reply+<token>@ addresses
 *     shared: 'info@org.example',                     // canSend, assigned to ann and bo
 *     readOnly: 'archive@org.example',                // exists, assigned to ann, canSend false
 *     private: 'treasurer@org.example',               // assigned to bo only
 *     members: { ann, bo, outsider },
 *     inbox: [ { subject, from }, ... ],              // >= 3 messages already in `shared`, oldest first
 *     sentLog: () => [{ from, to, cc, subject, text, replyTo, inReplyTo }]   // what left the building
 *     listservAddress,                                // not subscribed at start
 *   }
 */

import assert from 'node:assert/strict';
import { MailError, assertMailService } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof MailError || e?.name === 'MailError', `expected MailError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runMailConformance(t, makeProvider) {
  const fresh = async () => {
    const p = await makeProvider();
    assertMailService(p.service);
    return p;
  };
  const probe = await fresh();
  const caps = await probe.service.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;
  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });

  await sub('lists the mailboxes assigned to a member', async () => {
    const { service: s, fixture: f } = await fresh();
    const ann = await s.listMailboxes({ assignedTo: f.members.ann });
    assert.deepEqual(ann.map((m) => m.address).sort(), [f.readOnly, f.shared].sort());
    const bo = await s.listMailboxes({ assignedTo: f.members.bo });
    assert.deepEqual(bo.map((m) => m.address).sort(), [f.private, f.shared].sort());
    assert.deepEqual(await s.listMailboxes({ assignedTo: f.members.outsider }), []);
    const shared = ann.find((m) => m.address === f.shared);
    assert.equal(shared.canSend, true);
    assert.deepEqual([...shared.assignedTo].sort(), [f.members.ann, f.members.bo].sort());
    assert.equal(ann.find((m) => m.address === f.readOnly).canSend, false);
    assert.ok((await s.listMailboxes()).length >= 3);
  });

  await sub('sends as the shared mailbox with a relay Reply-To that maps back to the sender', needs('send'), async () => {
    const { service: s, fixture: f } = await fresh();
    const r = await s.send(f.shared, { to: ['Someone@Example.net'], subject: 'Hello', text: 'Body' }, { actor: f.members.ann });
    assert.equal(r.from, f.shared);
    assert.match(r.replyTo, new RegExp(`^reply\\+[^@\\s]+@${f.relayDomain.replace(/\./g, '\\.')}$`));
    assert.ok(r.messageId);
    const out = f.sentLog().at(-1);
    assert.equal(out.from, f.shared);
    assert.deepEqual(out.to, ['someone@example.net']);
    assert.equal(out.replyTo, r.replyTo);
    assert.notEqual(out.from, f.members.ann, 'member address is never the sender');
    assert.deepEqual(await s.resolveReply(r.replyTo), { mailbox: f.shared, sender: f.members.ann });
    assert.deepEqual(await s.resolveReply(`"Reply" <${r.replyTo}>`), { mailbox: f.shared, sender: f.members.ann });
    const r2 = await s.send(f.shared, { to: ['x@example.net'], subject: 'Again', text: 'T', inReplyTo: '<abc@example.net>' }, { actor: f.members.bo });
    assert.notEqual(r2.replyTo, r.replyTo, 'each send gets its own relay address');
    assert.equal(f.sentLog().at(-1).inReplyTo, '<abc@example.net>');
    assert.deepEqual(await s.resolveReply(r2.replyTo), { mailbox: f.shared, sender: f.members.bo });
  });

  await sub('resolveReply ignores addresses that are not relay addresses', needs('send'), async () => {
    const { service: s, fixture: f } = await fresh();
    for (const a of ['someone@example.net', `reply+nope@${f.relayDomain}`, `reply+@${f.relayDomain}`, 'reply+tok@elsewhere.example', 'garbage', '']) {
      assert.equal(await s.resolveReply(a), null, a);
    }
  });

  await sub('send refuses unassigned actors, read-only mailboxes and bad messages, and sends nothing', needs('send'), async () => {
    const { service: s, fixture: f } = await fresh();
    const msg = { to: ['x@example.net'], subject: 'S', text: 'T' };
    await rejects(s.send(f.shared, msg, { actor: f.members.outsider }), 'forbidden');
    await rejects(s.send(f.private, msg, { actor: f.members.ann }), 'forbidden');
    await rejects(s.send(f.readOnly, msg, { actor: f.members.ann }), 'forbidden');
    await rejects(s.send('nonexistent@org.example', msg, { actor: f.members.ann }), 'not_found');
    await rejects(s.send(f.shared, msg, {}), 'validation');
    for (const bad of [null, {}, { ...msg, to: [] }, { ...msg, to: ['not-an-address'] }, { ...msg, subject: '' }, { ...msg, subject: 'a\r\nBcc: x@y.z' }, { ...msg, text: '' }, { ...msg, cc: 'x@y.z' }, { ...msg, inReplyTo: 'a b' }]) {
      await rejects(s.send(f.shared, bad, { actor: f.members.ann }), 'validation');
    }
    assert.equal(f.sentLog().length, 0, 'refused sends sent nothing');
  });

  await sub('lists inbox metadata newest first, with paging', needs('inbox'), async () => {
    const { service: s, fixture: f } = await fresh();
    const page1 = await s.listMessages(f.shared, { actor: f.members.ann, limit: 2 });
    assert.equal(page1.messages.length, 2);
    assert.equal(page1.messages[0].subject, f.inbox.at(-1).subject);
    assert.ok(page1.nextCursor);
    const page2 = await s.listMessages(f.shared, { actor: f.members.ann, limit: 2, cursor: page1.nextCursor });
    assert.equal(page2.messages[0].subject, f.inbox.at(-3).subject);
    const all = await s.listMessages(f.shared, { actor: f.members.bo, limit: 100 });
    assert.deepEqual(all.messages.map((m) => m.subject), [...f.inbox].reverse().map((m) => m.subject));
    assert.equal(all.nextCursor, null);
    const m = all.messages[0];
    for (const k of ['id', 'from', 'to', 'subject', 'receivedAt', 'seen', 'size', 'preview']) assert.ok(k in m, `message.${k}`);
    assert.ok(Array.isArray(m.to));
    assert.equal(Number.isNaN(Date.parse(m.receivedAt)), false);
    await rejects(s.listMessages(f.shared, { actor: f.members.ann, limit: 0 }), 'validation');
    await rejects(s.listMessages(f.shared, { actor: f.members.ann, cursor: 'garbage' }), 'validation');
  });

  await sub('reads one message, and refuses another member\'s mailbox', needs('inbox'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [first] = (await s.listMessages(f.shared, { actor: f.members.ann })).messages;
    const got = await s.getMessage(f.shared, first.id, { actor: f.members.ann });
    assert.deepEqual(got, first);
    await rejects(s.getMessage(f.shared, 'no-such-message', { actor: f.members.ann }), 'not_found');
    await rejects(s.getMessage(f.shared, first.id, { actor: f.members.outsider }), 'forbidden');
    await rejects(s.listMessages(f.private, { actor: f.members.ann }), 'forbidden');
    await rejects(s.listMessages(f.shared, {}), 'validation');
    await rejects(s.listMessages('nonexistent@org.example', { actor: f.members.ann }), 'not_found');
  });

  await sub('inbox access is refused, not faked, when unsupported', caps.inbox ? { skip: 'provider supports inbox' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.listMessages(f.shared, { actor: f.members.ann }), 'unsupported');
    await rejects(s.getMessage(f.shared, 'x', { actor: f.members.ann }), 'unsupported');
  });

  await sub('send is refused, not faked, when unsupported', caps.send ? { skip: 'provider supports send' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.send(f.shared, { to: ['x@example.net'], subject: 'S', text: 'T' }, { actor: f.members.ann }), 'unsupported');
  });

  await sub('listserv: subscribe, status, list and unsubscribe are idempotent', needs('listserv'), async () => {
    const { service: s, fixture: f } = await fresh();
    const a = f.listservAddress;
    assert.deepEqual(await s.listservStatus(a), { address: a, subscribed: false });
    assert.deepEqual(await s.listservSubscribe(a.toUpperCase()), { address: a, subscribed: true });
    assert.deepEqual(await s.listservSubscribe(a), { address: a, subscribed: true });
    assert.deepEqual((await s.listservMembers()).filter((m) => m.address === a), [{ address: a }]);
    assert.equal((await s.listservStatus(a)).subscribed, true);
    assert.deepEqual(await s.listservUnsubscribe(a), { address: a, subscribed: false });
    assert.deepEqual(await s.listservUnsubscribe(a), { address: a, subscribed: false });
    assert.equal((await s.listservMembers()).some((m) => m.address === a), false);
    await rejects(s.listservSubscribe('not-an-address'), 'validation');
  });

  await sub('listserv is refused, not faked, when unsupported', caps.listserv ? { skip: 'provider supports listserv' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.listservSubscribe(f.listservAddress), 'unsupported');
    await rejects(s.listservMembers(), 'unsupported');
  });
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createMailAdapter, UNSUPPORTED } from '../mail/adapter.mjs';
import { createMemoryPorts, startFakeMailServer } from '../mail/fake-mail.mjs';
import { runMailConformance } from '../mail/conformance.mjs';
import { MailError } from '../mail/interface.mjs';
import { createMailPlugin } from '../mail/plugin.mjs';

const RELAY = 'relay.example.org';
const M = { shared: 'info@org.example', readOnly: 'archive@org.example', private: 'treasurer@org.example' };
const MEMBERS = { ann: 'ann@member.example', bo: 'bo@member.example', outsider: 'zed@member.example' };
const INBOX = [
  { subject: 'one', from: 'a@ext.example', receivedAt: '2027-01-01T10:00:00Z' },
  { subject: 'two', from: 'b@ext.example', receivedAt: '2027-01-02T10:00:00Z', seen: true },
  { subject: 'three', from: 'c@ext.example', receivedAt: '2027-01-03T10:00:00Z' },
  { subject: 'four', from: 'd@ext.example', receivedAt: '2027-01-04T10:00:00Z' },
];

async function build(opts = {}) {
  const server = await startFakeMailServer();
  for (const a of Object.values(M)) server.addAccount(a);
  for (const e of INBOX) server.addEmail(M.shared, e);
  const ports = createMemoryPorts({
    mailboxes: [
      { address: M.shared, displayName: 'Info', canSend: true, members: [MEMBERS.ann, MEMBERS.bo] },
      { address: M.readOnly, displayName: 'Archive', canSend: false, members: [MEMBERS.ann] },
      { address: M.private, displayName: 'Treasurer', canSend: true, members: [MEMBERS.bo] },
    ],
  });
  const service = createMailAdapter({
    relayDomain: RELAY,
    ...ports,
    jmap: { baseUrl: server.baseUrl, token: server.token },
    mailgun: { apiKey: server.apiKey, domain: server.domain, baseUrl: server.baseUrl },
    ...opts,
  });
  return {
    server,
    ports,
    service,
    fixture: { relayDomain: RELAY, ...M, members: MEMBERS, inbox: INBOX, sentLog: () => server.sent, listservAddress: 'list-member@member.example' },
  };
}

test('mail adapter passes the mail/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runMailConformance(t, async () => {
      const b = await build();
      servers.push(b.server);
      return { service: b.service, fixture: b.fixture };
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('mail adapter declares what is not wired and refuses it', async () => {
  const b = await build({ jmap: undefined, mailgun: undefined, listserv: undefined });
  try {
    const caps = await b.service.capabilities();
    assert.deepEqual([caps.send, caps.inbox, caps.listserv], [false, false, false]);
    for (const k of ['send', 'inbox', 'listserv']) assert.equal(caps.unsupported[k], UNSUPPORTED[k]);
    await assert.rejects(b.service.send(M.shared, { to: ['x@e.example'], subject: 's', text: 't' }, { actor: MEMBERS.ann }), (e) => e.code === 'unsupported');
    assert.equal((await b.service.listMailboxes({ assignedTo: MEMBERS.ann })).length, 2, 'assignments still readable');
  } finally {
    await b.server.close();
  }
});

test('reply addresses are built and parsed by the mail plugin, and bad credentials do not leak', async () => {
  const b = await build({ mailgun: undefined });
  const s2 = createMailAdapter({
    relayDomain: RELAY, ...b.ports,
    mailgun: { apiKey: 'wrong-secret-key', domain: b.server.domain, baseUrl: b.server.baseUrl },
  });
  try {
    await assert.rejects(s2.send(M.shared, { to: ['x@e.example'], subject: 's', text: 't' }, { actor: MEMBERS.ann }), (e) => {
      assert.ok(e instanceof MailError && e.code === 'upstream');
      assert.ok(!e.message.includes('wrong-secret-key'));
      return true;
    });
    const plugin = createMailPlugin({ relayDomain: RELAY });
    assert.equal(plugin.parseReplyAddress(plugin.buildReplyAddress('abc123')), 'abc123');
  } finally {
    await b.server.close();
  }
});

test('mail sovereignty block already declares the hosted relay', () => {
  const p = createMailPlugin();
  assert.ok(p.provides.some((x) => x.interface === 'mail/v1'));
  const mg = p.sovereignty.externalServices.find((x) => x.name === 'Mailgun');
  assert.ok(mg && mg.optional === true && mg.defaultEnabled === false);
});

import { schemaModule } from '../mail/graphql.mjs';
import { checkSchemaModule } from './schema-module-helpers.mjs';

test('mail schema module is well-formed and uses the declared grant', () => {
  checkSchemaModule(schemaModule, { grants: ['cap-mail-admin'], types: ['MailMailbox', 'MailMessage', 'MailSendResult', 'MailListservStatus'], prefix: 'Mail' });
});

test('mail resolvers act as the viewer and hide mailboxes they are not assigned to', async () => {
  const b = await build();
  try {
    const r = schemaModule.resolvers({ provider: b.service });
    const as = (id, isAdmin = false) => ({ viewer: { id, groups: [], isAdmin } });
    const boxes = await r.Query.mailMailboxes(null, {}, as(MEMBERS.ann));
    assert.deepEqual(boxes.map((m) => m.address).sort(), [M.readOnly, M.shared].sort());
    const page = await r.MailMailbox.messages(boxes.find((m) => m.address === M.shared), { limit: 2 }, as(MEMBERS.ann));
    assert.equal(page.messages.length, 2);
    assert.match(r.MailMessage.id(page.messages[0]), /^info@org\.example\|/);
    await assert.rejects(r.MailMailbox.messages({ address: M.private }, {}, as(MEMBERS.ann)), { code: 'not_found' });
    assert.equal(await r.Query.mailMessage(null, { mailbox: M.private, id: 'x' }, as(MEMBERS.ann)), null);
    await assert.rejects(r.Mutation.mailSend(null, { mailbox: M.private, message: { to: ['x@e.example'], subject: 's', text: 't' } }, as(MEMBERS.ann)), { code: 'not_found' });
    const sent = await r.Mutation.mailSend(null, { mailbox: M.shared, message: { to: ['x@e.example'], subject: 's', text: 't' } }, as(MEMBERS.ann));
    assert.match(sent.replyTo, /^reply\+/);
    // listserv: own address only unless admin
    assert.equal((await r.Mutation.mailListservSubscribe(null, {}, as(MEMBERS.ann))).address, MEMBERS.ann);
    await assert.rejects(r.Mutation.mailListservSubscribe(null, { address: MEMBERS.bo }, as(MEMBERS.ann)), { code: 'forbidden' });
    assert.equal((await r.Mutation.mailListservSubscribe(null, { address: MEMBERS.bo }, as(MEMBERS.ann, true))).subscribed, true);
    const viaNode = await schemaModule.nodes.MailMessage.load(r.MailMessage.id(page.messages[0]), { provider: b.service, ctx: as(MEMBERS.ann) });
    assert.equal(viaNode.subject, 'four');
    assert.equal(await schemaModule.nodes.MailMessage.load(r.MailMessage.id(page.messages[0]), { provider: b.service, ctx: as(MEMBERS.outsider) }), null);
  } finally {
    await b.server.close();
  }
});

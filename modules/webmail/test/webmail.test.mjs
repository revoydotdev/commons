/**
 * Tests for Commons webmail LMTP parsing, relay threads, drafts, and listserv fanout.
 * @license AGPL-3.0-or-later
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createJobQueue, createCommandBus } from '../../../packages/core/src/index.mjs';
import { createMailPlugin } from '../../../plugins/mail/plugin.mjs';
import { parseInboundEnvelope } from '../lmtp.mjs';
import { createWebmailModule } from '../server.mjs';
import { createListservModule } from '../listserv.mjs';

test('parseInboundEnvelope extracts reply-relay tokens and sanitizes headers', () => {
  const parsed = parseInboundEnvelope(
    {
      from: 'External Person <External@Example.org>',
      to: ['Support <support@example.org>', 'reply+tok_ABC-123@relay.example.org'],
      subject: 'Re: Hello\r\nBcc: evil@example.org',
      text: 'Body line 1\nBody line 2',
      headers: {
        'X-Trace': 'abc\r\nInjected: yes',
        'Bad Header': 'dropped',
        'X-List': ['one', 'two'],
      },
    },
    { relayDomain: 'relay.example.org' },
  );

  assert.equal(parsed.from, 'external@example.org');
  assert.ok(parsed.to.includes('support@example.org'));
  assert.equal(parsed.subject.includes('\n'), false);
  assert.equal(parsed.subject.includes('\r'), false);
  assert.equal(parsed.text, 'Body line 1\nBody line 2');
  assert.equal(parsed.headers['x-trace'], 'abc Injected: yes');
  assert.equal(parsed.headers['bad header'], undefined);
  assert.equal(parsed.headers['x-list'], 'one, two');
  assert.deepEqual(parsed.threadTokens, ['tok_ABC-123']);
  assert.equal(parsed.threadToken, 'tok_ABC-123');
});

test('parseInboundEnvelope ignores other domains and plain addresses', () => {
  const parsed = parseInboundEnvelope(
    {
      from: 'member@example.org',
      to: ['support@example.org', 'reply+tok@other.example.org'],
      subject: 'No relay token here',
      text: 'Hello',
      headers: {},
    },
    { relayDomain: 'relay.example.org' },
  );
  assert.equal(parsed.threadToken, null);
  assert.deepEqual(parsed.threadTokens, []);

  const plain = parseInboundEnvelope({ from: 'member@example.org', to: 'support@example.org' });
  assert.equal(plain.threadToken, null);
  assert.equal(plain.to[0], 'support@example.org');
});

test('webmail receiveMessage creates and appends relay threads, inbox filters by mailbox', () => {
  const mailPlugin = createMailPlugin({ relayDomain: 'relay.example.org' });
  const jobs = createJobQueue();
  const commands = createCommandBus();
  const webmail = createWebmailModule({ mailPlugin, commands, jobs });

  const first = webmail.receiveMessage({
    from: 'member@example.org',
    to: 'support@example.org',
    subject: 'Question about membership',
    text: 'How do I join?',
    headers: { 'Message-ID': '<m1@example.org>' },
  });

  assert.ok(first.threadToken);
  assert.equal(first.isNewThread, true);
  assert.equal(first.replyAddress, `reply+${first.threadToken}@relay.example.org`);
  assert.equal(webmail.getThread(first.threadToken).messages.length, 1);
  assert.equal(webmail.listInbox().length, 1);
  assert.equal(webmail.listInbox('support@example.org').length, 1);
  assert.equal(webmail.listInbox('SUPPORT@EXAMPLE.ORG').length, 1);
  assert.equal(webmail.listInbox('other@example.org').length, 0);

  const reply = webmail.receiveMessage({
    from: 'member@example.org',
    to: first.replyAddress,
    subject: 'Re: Question about membership',
    text: 'Following up on my question.',
    headers: {},
  });

  assert.equal(reply.isNewThread, false);
  assert.equal(reply.threadToken, first.threadToken);
  assert.equal(reply.replyAddress, first.replyAddress);

  const thread = webmail.getThread(first.replyAddress);
  assert.equal(thread.token, first.threadToken);
  assert.equal(thread.replyAddress, first.replyAddress);
  assert.equal(thread.mailbox, 'support@example.org');
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0].direction, 'inbound');
  assert.equal(thread.messages[1].direction, 'inbound');
  assert.equal(webmail.listInbox('support@example.org').length, 2);
  assert.equal(webmail.getThread('missing-token'), null);
});

test('webmail replyToThread enqueues outbound mail job and records audit command', () => {
  const mailPlugin = createMailPlugin({ relayDomain: 'relay.example.org' });
  const jobs = createJobQueue();
  const commands = createCommandBus();
  const webmail = createWebmailModule({ mailPlugin, commands, jobs });

  const inbound = webmail.receiveMessage({
    from: 'member@example.org',
    to: 'support@example.org',
    subject: 'Invoice request',
    text: 'Please send the invoice.',
    headers: {},
  });

  const sent = webmail.replyToThread(inbound.threadToken, {
    body: 'Invoice attached.',
    actor: 'admin@example.org',
    signature: 'Support Team',
  });

  assert.ok(sent.jobId);
  assert.match(sent.jobId, /^job_/);
  assert.equal(sent.to, 'member@example.org');
  assert.equal(sent.from, 'support@example.org');
  assert.match(sent.subject, /^Re: /);
  assert.match(sent.body, /Invoice attached\./);
  assert.match(sent.body, /Support Team/);

  const outboundJobs = jobs.listJobs({ type: 'mail.outbound' });
  assert.equal(outboundJobs.length, 1);
  const payload = outboundJobs[0].payload;
  assert.equal(payload.to, 'member@example.org');
  assert.equal(payload.from, 'support@example.org');
  assert.equal(payload.actor, 'admin@example.org');
  assert.equal(payload.threadToken, inbound.threadToken);
  assert.equal(payload.replyAddress, inbound.replyAddress);
  assert.match(payload.body, /Invoice attached\./);
  assert.match(payload.body, /Support Team/);

  const audit = commands.auditLog();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].type, 'webmail.reply.sent');
  assert.equal(audit[0].actor, 'admin@example.org');
  assert.equal(audit[0].payload.threadToken, inbound.threadToken);

  const thread = webmail.getThread(inbound.threadToken);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[1].direction, 'outbound');
  assert.equal(thread.messages[1].jobId, sent.jobId);
  assert.throws(
    () => webmail.replyToThread('unknown-token', { body: 'Hello' }),
    /Thread not found/,
  );
  assert.throws(
    () => webmail.replyToThread(inbound.threadToken, { body: '   ' }),
    /reply body is required/,
  );
});

test('webmail saveDraft upserts and listDrafts returns newest first', () => {
  const webmail = createWebmailModule({});
  const one = webmail.saveDraft({
    to: 'member@example.org',
    subject: 'Draft one',
    body: 'Body one',
  });
  assert.match(one.id, /^draft_/);
  assert.equal(one.status, 'draft');
  assert.equal(webmail.listDrafts().length, 1);

  const updated = webmail.saveDraft({
    id: one.id,
    to: 'member@example.org',
    subject: 'Draft one edited',
    body: 'Body one edited',
  });
  assert.equal(updated.id, one.id);
  assert.equal(updated.createdAt, one.createdAt);
  assert.equal(updated.subject, 'Draft one edited');

  const two = webmail.saveDraft({
    to: 'other@example.org',
    subject: 'Draft two',
    body: 'Body two',
  });
  const drafts = webmail.listDrafts();
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].id, two.id);
  const refreshed = drafts.find((draft) => draft.id === one.id);
  assert.equal(refreshed.body, 'Body one edited');
  assert.equal(refreshed.subject, 'Draft one edited');
});

test('listserv planFanout queries directory, deduplicates emails, and enqueues durable jobs', async () => {
  const calls = [];
  const directory = {
    async search(query) {
      calls.push(query);
      return [
        { username: 'ada', email: 'Ada@Example.org' },
        { username: 'ada2', email: 'ada@example.org' },
        { username: 'bob', mail: 'bob@example.org' },
        { username: 'broken', email: 'not-an-email' },
        'carol@example.org',
      ];
    },
  };
  const jobs = createJobQueue();
  const listserv = createListservModule({ jobs, directory });

  const plan = await listserv.planFanout({
    listName: 'housing',
    silo: 'housing',
    subject: 'Weekly update',
    body: 'Hello list members.',
    actor: 'admin@example.org',
  });

  assert.deepEqual(calls, [{ silo: 'housing' }]);
  assert.deepEqual(plan.recipients, ['ada@example.org', 'bob@example.org', 'carol@example.org']);
  assert.equal(plan.count, 3);
  assert.equal(plan.enqueuedCount, 3);
  assert.equal(plan.jobIds.length, 3);
  assert.equal(jobs.stats().total, 3);

  const deliverJobs = jobs.listJobs({ type: 'listserv.deliver' });
  assert.equal(deliverJobs.length, 3);
  const targets = deliverJobs.map((job) => job.payload.to).sort();
  assert.deepEqual(targets, ['ada@example.org', 'bob@example.org', 'carol@example.org']);
  for (const job of deliverJobs) {
    assert.equal(job.status, 'pending');
    assert.equal(job.payload.listName, 'housing');
    assert.equal(job.payload.silo, 'housing');
    assert.equal(job.payload.subject, 'Weekly update');
    assert.equal(job.payload.body, 'Hello list members.');
    assert.equal(job.payload.actor, 'admin@example.org');
  }
});

test('listserv planFanout handles empty results and validates inputs', async () => {
  const jobs = createJobQueue();
  const directory = { search: async () => [] };
  const listserv = createListservModule({ jobs, directory });
  const plan = await listserv.planFanout({
    listName: 'announcements',
    silo: 'empty-silo',
    subject: 'Nothing',
    body: 'Nobody here',
    actor: 'admin@example.org',
  });
  assert.equal(plan.count, 0);
  assert.equal(plan.jobIds.length, 0);
  assert.equal(jobs.stats().total, 0);
  await assert.rejects(
    () => listserv.planFanout({ listName: '  ', silo: 'housing' }),
    /listName is required/,
  );
  assert.throws(() => createListservModule({}), /jobs\.enqueue/);
});

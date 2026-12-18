/**
 * Commons Shared-Mailbox Admin Webmail Module.
 *
 * Inbound LMTP/Mailgun messages are parsed, grouped into reply-relay threads
 * (`reply+<token>@<relayDomain>`), exposed through an inbox and thread view,
 * and answered through the durable job queue with an audited command.
 *
 * @license AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import {
  parseInboundEnvelope,
  extractThreadToken,
  buildReplyAddress as buildFallbackReplyAddress,
} from './lmtp.mjs';

const DEFAULT_RELAY_DOMAIN = 'example.org';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isThenable(value) {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function'
  );
}

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  let raw = value.trim().replace(/^mailto:/i, '');
  const angle = raw.match(/<\s*([^<>]+)\s*>/);
  if (angle) raw = angle[1].trim();
  raw = raw.replace(/^"|"$/g, '').trim().toLowerCase();
  return EMAIL_PATTERN.test(raw) ? raw : '';
}

function normalizeDomain(value) {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, '')
    : '';
}

function normalizeActor(actor) {
  if (typeof actor === 'string' && actor.trim()) return actor.trim();
  if (actor !== null && typeof actor === 'object') {
    for (const key of ['email', 'username', 'id', 'name']) {
      if (typeof actor[key] === 'string' && actor[key].trim()) return actor[key].trim();
    }
  }
  return 'system';
}

function cleanLine(value) {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim() : '';
}

function normalizeTokenInput(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  const extracted = extractThreadToken(raw);
  if (extracted) return extracted;
  if (raw.includes('@')) return '';
  return raw.replace(/^reply\+/i, '').trim();
}

function resolveRelayDomain(mailPlugin, explicit) {
  const direct = normalizeDomain(explicit);
  if (direct) return direct;
  if (mailPlugin) {
    const fromProp = normalizeDomain(
      mailPlugin.relayDomain || mailPlugin.config?.relayDomain || mailPlugin.config?.replyDomain,
    );
    if (fromProp) return fromProp;
    if (typeof mailPlugin.buildReplyAddress === 'function') {
      try {
        const address = mailPlugin.buildReplyAddress('commons-probe');
        if (typeof address === 'string' && address.includes('@')) {
          const domain = normalizeDomain(address.slice(address.lastIndexOf('@') + 1));
          if (domain) return domain;
        }
      } catch {
        // Fall back to the default domain below.
      }
    }
  }
  return DEFAULT_RELAY_DOMAIN;
}

function isReplyLocal(local) {
  return typeof local === 'string' && /^reply\+/i.test(local);
}

function isReplyAddress(address) {
  if (typeof address !== 'string') return false;
  const at = address.lastIndexOf('@');
  if (at <= 0) return false;
  return isReplyLocal(address.slice(0, at));
}

function addParticipant(thread, value) {
  const email = normalizeEmail(value);
  if (!email || isReplyAddress(email)) return;
  if (!thread.participants.includes(email)) thread.participants.push(email);
}

/**
 * Create the shared-mailbox webmail module.
 *
 * @param {{
 *   mailPlugin?: { buildReplyAddress?: Function, parseReplyAddress?: Function },
 *   commands?: { execute: Function },
 *   jobs?: { enqueue: Function },
 *   relayDomain?: string
 * }} deps
 */
export function createWebmailModule(deps = {}) {
  const { mailPlugin, commands, jobs, relayDomain } = isPlainObject(deps) ? deps : {};
  const relay = resolveRelayDomain(mailPlugin, relayDomain);

  /** @type {Map<string, object>} */
  const threads = new Map();
  /** @type {Map<string, object>} */
  const drafts = new Map();
  /** @type {Map<string, number>} */
  const draftOrderById = new Map();
  let messageSequence = 0;
  let draftSequence = 0;
  let draftOrder = 0;

  function replyAddressFor(token) {
    if (mailPlugin && typeof mailPlugin.buildReplyAddress === 'function') {
      try {
        const address = mailPlugin.buildReplyAddress(token);
        if (typeof address === 'string' && address.includes('@')) return address;
      } catch {
        // Fall back to the canonical local construction.
      }
    }
    return buildFallbackReplyAddress(token, relay);
  }

  function tokenFromPlugin(parsed, msg) {
    if (!mailPlugin || typeof mailPlugin.parseReplyAddress !== 'function') return null;
    const candidates = [];
    const add = (value) => {
      if (Array.isArray(value)) {
        for (const item of value) add(item);
      } else if (typeof value === 'string') {
        for (const part of value.split(',')) {
          const trimmed = part.trim();
          if (trimmed) candidates.push(trimmed);
        }
      }
    };
    add(msg?.to);
    add(msg?.cc);
    add(parsed.to);
    add(parsed.cc);
    for (const key of ['to', 'cc', 'delivered-to', 'x-original-to', 'x-envelope-to', 'envelope-to']) {
      add(parsed.headers[key]);
    }
    for (const candidate of candidates) {
      try {
        const token = mailPlugin.parseReplyAddress(candidate);
        if (typeof token === 'string' && token.trim()) return token.trim();
      } catch {
        // Ignore malformed candidates.
      }
    }
    return null;
  }

  function firstMailboxRecipient(to) {
    for (const address of to) {
      if (isReplyAddress(address)) continue;
      return address;
    }
    return '';
  }

  function cloneMessage(message) {
    return cloneValue(message);
  }

  function cloneThread(thread) {
    const out = cloneValue(thread);
    return {
      ...out,
      id: thread.token,
      token: thread.token,
      threadToken: thread.token,
      replyAddress: thread.replyAddress,
      replyTo: thread.replyAddress,
      messageCount: thread.messages.length,
    };
  }

  /**
   * Receive an inbound LMTP/Mailgun message. Creates a new relay thread when
   * no `reply+<token>@` recipient matches an existing thread, otherwise
   * appends to the existing thread.
   */
  function receiveMessage(msg = {}) {
    if (!isPlainObject(msg)) {
      throw new TypeError('message must be an object');
    }
    const parseOptions = {};
    if (typeof msg.relayDomain === 'string' && msg.relayDomain.trim()) {
      parseOptions.relayDomain = msg.relayDomain;
    }
    const parsed = parseInboundEnvelope(msg, parseOptions);

    let token =
      parsed.threadToken ||
      (typeof msg.threadToken === 'string' ? normalizeTokenInput(msg.threadToken) : '') ||
      (typeof msg.token === 'string' ? normalizeTokenInput(msg.token) : '') ||
      tokenFromPlugin(parsed, msg);

    const now = new Date().toISOString();
    let thread = token ? threads.get(token) : undefined;
    const explicitMailbox = normalizeEmail(msg.mailbox || msg.mailboxAddress || msg.account);
    const derivedMailbox = explicitMailbox || firstMailboxRecipient(parsed.to);

    let isNewThread = false;
    if (!thread) {
      if (!token) token = randomUUID();
      thread = {
        token,
        replyAddress: replyAddressFor(token),
        mailbox: derivedMailbox || null,
        subject: parsed.subject,
        createdAt: now,
        updatedAt: now,
        messages: [],
        participants: [],
        messageCount: 0,
      };
      threads.set(token, thread);
      isNewThread = true;
    } else if (!thread.mailbox && derivedMailbox) {
      thread.mailbox = derivedMailbox;
    } else if (explicitMailbox && thread.mailbox !== explicitMailbox) {
      thread.mailbox = explicitMailbox;
    }

    const messageSequenceId = ++messageSequence;
    const message = {
      id: `msg_${String(messageSequenceId).padStart(5, '0')}`,
      seq: messageSequenceId,
      direction: 'inbound',
      status: 'received',
      from: parsed.from,
      to: parsed.to,
      cc: parsed.cc,
      subject: parsed.subject,
      body: parsed.text,
      text: parsed.text,
      preview: parsed.text.slice(0, 140),
      headers: parsed.headers,
      mailbox: thread.mailbox || derivedMailbox || null,
      threadToken: thread.token,
      token: thread.token,
      replyAddress: thread.replyAddress,
      replyTo: thread.replyAddress,
      messageId: cleanLine(msg.messageId || parsed.headers['message-id']) || null,
      receivedAt: now,
      createdAt: now,
      read: false,
    };

    thread.messages.push(message);
    thread.updatedAt = now;
    thread.messageCount = thread.messages.length;
    addParticipant(thread, parsed.from);
    for (const address of parsed.to) addParticipant(thread, address);

    return {
      ...cloneMessage(message),
      message: cloneMessage(message),
      thread: cloneThread(thread),
      threadToken: thread.token,
      token: thread.token,
      replyAddress: thread.replyAddress,
      isNewThread,
    };
  }

  /**
   * List received messages in the shared inbox, optionally filtered by mailbox.
   */
  function listInbox(mailbox) {
    const filterRaw = typeof mailbox === 'string' ? mailbox.trim() : '';
    const filter = filterRaw ? normalizeEmail(filterRaw) || filterRaw.toLowerCase() : '';
    const items = [];

    for (const thread of threads.values()) {
      for (const message of thread.messages) {
        if (message.direction !== 'inbound') continue;
        if (filter) {
          const candidates = [
            message.mailbox,
            thread.mailbox,
            ...(Array.isArray(message.to) ? message.to : []),
          ]
            .filter(Boolean)
            .map((value) => String(value).toLowerCase());
          if (!candidates.includes(filter)) continue;
        }
        items.push({
          ...cloneMessage(message),
          threadId: thread.token,
          threadSubject: thread.subject,
          threadMessageCount: thread.messages.length,
        });
      }
    }

    items.sort((a, b) => {
      const byTime = String(b.receivedAt || '').localeCompare(String(a.receivedAt || ''));
      if (byTime !== 0) return byTime;
      return (b.seq || 0) - (a.seq || 0);
    });
    return items;
  }

  /**
   * Get a reply-relay thread by token (or full `reply+<token>@` address).
   */
  function getThread(token) {
    const normalized = normalizeTokenInput(token);
    if (!normalized) return null;
    const thread = threads.get(normalized);
    return thread ? cloneThread(thread) : null;
  }

  /**
   * Reply to a relay thread: enqueues a durable `mail.outbound` job and records
   * the reply in the command bus audit trail.
   */
  function replyToThread(token, options = {}) {
    const normalized = normalizeTokenInput(token);
    const thread = normalized ? threads.get(normalized) : undefined;
    if (!thread) {
      const error = new Error(`Thread not found: ${String(token ?? '')}`);
      error.code = 'THREAD_NOT_FOUND';
      error.status = 404;
      throw error;
    }
    const opts = isPlainObject(options) ? options : {};
    const rawBody = opts.body;
    if (typeof rawBody !== 'string' || !rawBody.trim()) {
      throw new TypeError('reply body is required');
    }
    const actor = normalizeActor(opts.actor);
    const signature = typeof opts.signature === 'string' ? opts.signature.trim() : '';
    const fullBody = signature ? `${rawBody}\n\n-- \n${signature}` : rawBody;

    const lastInbound = [...thread.messages].reverse().find((message) => message.direction === 'inbound');
    const to = normalizeEmail(opts.to) || normalizeEmail(lastInbound?.from) || thread.mailbox || '';
    const from = thread.mailbox || normalizeEmail(opts.from) || normalizeEmail(actor) || '';
    const baseSubject = cleanLine(thread.subject);
    const subject = /^re:/i.test(baseSubject)
      ? baseSubject
      : baseSubject
        ? `Re: ${baseSubject}`
        : 'Re: (no subject)';

    const jobPayload = {
      to,
      from,
      subject,
      text: fullBody,
      body: fullBody,
      actor,
      signature: signature || null,
      threadToken: thread.token,
      token: thread.token,
      replyAddress: thread.replyAddress,
      replyTo: thread.replyAddress,
      mailbox: thread.mailbox || null,
      inReplyTo: lastInbound?.messageId || null,
      inReplyToMessageId: lastInbound?.id || null,
    };

    function performReply() {
      const now = new Date().toISOString();
      const job =
        jobs && typeof jobs.enqueue === 'function'
          ? jobs.enqueue('mail.outbound', jobPayload, {
              idempotencyKey: `webmail:outbound:${thread.token}:${randomUUID()}`,
              maxAttempts: 5,
            })
          : null;
      const outbound = {
        id: `msg_${String(++messageSequence).padStart(5, '0')}`,
        seq: messageSequence,
        direction: 'outbound',
        status: job ? 'queued' : 'pending',
        from,
        to: to ? [to] : [],
        cc: [],
        subject,
        body: fullBody,
        text: fullBody,
        preview: fullBody.slice(0, 140),
        headers: {},
        actor,
        signature: signature || null,
        mailbox: thread.mailbox || null,
        threadToken: thread.token,
        token: thread.token,
        replyAddress: thread.replyAddress,
        replyTo: thread.replyAddress,
        messageId: null,
        jobId: job ? job.id : null,
        createdAt: now,
        queuedAt: now,
        sentAt: null,
      };
      thread.messages.push(outbound);
      thread.updatedAt = now;
      thread.messageCount = thread.messages.length;
      addParticipant(thread, from);
      addParticipant(thread, to);

      return {
        id: outbound.id,
        messageId: outbound.id,
        threadToken: thread.token,
        token: thread.token,
        replyAddress: thread.replyAddress,
        from,
        to,
        subject,
        body: fullBody,
        actor,
        signature: signature || null,
        jobId: outbound.jobId,
        job: job ? cloneValue(job) : null,
        message: cloneMessage(outbound),
        thread: cloneThread(thread),
      };
    }

    if (commands && typeof commands.execute === 'function') {
      const command = {
        idempotencyKey: `webmail:reply:${thread.token}:${randomUUID()}`,
        type: 'webmail.reply.sent',
        actor,
        payload: {
          threadToken: thread.token,
          token: thread.token,
          replyAddress: thread.replyAddress,
          to,
          from,
          subject,
          body: fullBody,
          signature: signature || null,
          mailbox: thread.mailbox || null,
        },
      };
      return commands.execute(command, () => performReply());
    }
    return performReply();
  }

  /**
   * Create or update a webmail draft.
   */
  function saveDraft(draft) {
    if (!isPlainObject(draft)) {
      throw new TypeError('draft must be an object');
    }
    const now = new Date().toISOString();
    let id = typeof draft.id === 'string' && draft.id.trim() ? draft.id.trim() : '';
    if (!id) {
      do {
        draftSequence += 1;
        id = `draft_${String(draftSequence).padStart(4, '0')}`;
      } while (drafts.has(id));
    }
    const existing = drafts.get(id);
    const next = {
      ...(existing ? cloneValue(existing) : {}),
      ...cloneValue(draft),
      id,
      status: draft.status === undefined ? 'draft' : draft.status,
      subject: draft.subject === undefined
        ? (existing?.subject ?? '')
        : cleanLine(draft.subject),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    drafts.set(id, next);
    draftOrderById.set(id, ++draftOrder);
    return cloneValue(next);
  }

  /**
   * List saved drafts, most recently updated first.
   */
  function listDrafts() {
    return Array.from(drafts.values())
      .sort((a, b) => {
        const byTime = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        if (byTime !== 0) return byTime;
        return (draftOrderById.get(b.id) || 0) - (draftOrderById.get(a.id) || 0);
      })
      .map((draft) => cloneValue(draft));
  }

  return {
    receiveMessage,
    listInbox,
    getThread,
    replyToThread,
    saveDraft,
    listDrafts,
  };
}

export default createWebmailModule;

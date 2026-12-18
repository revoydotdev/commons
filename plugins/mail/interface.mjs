// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * mail/v1: shared mailboxes assigned to members, send-as with reply relay,
 * inbox metadata, and listserv membership.
 *
 * A provider exposes a `mail` service with these async methods:
 *
 *   capabilities()                                  -> Capabilities
 *   listMailboxes({ assignedTo? })                  -> Mailbox[]
 *   send(mailbox, message, { actor })               -> SendResult
 *   resolveReply(address)                           -> { mailbox, sender } | null
 *   listMessages(mailbox, { actor, limit?, cursor? }) -> { messages: MessageMeta[], nextCursor: string|null }
 *   getMessage(mailbox, messageId, { actor })       -> MessageMeta        (throws not_found)
 *   listservMembers()                               -> { address }[]
 *   listservStatus(address)                         -> { address, subscribed }
 *   listservSubscribe(address)                      -> { address, subscribed: true }
 *   listservUnsubscribe(address)                    -> { address, subscribed: false }
 *
 * Shapes:
 *   Mailbox      { address, displayName, canSend, assignedTo: string[] }
 *   message      { to: string[], cc?: string[], subject, text, html?, inReplyTo? }
 *   SendResult   { messageId, from, replyTo }
 *   MessageMeta  { id, from, to: string[], subject, receivedAt, seen, size, preview }
 *
 * Send-as and reply relay: the message leaves from the shared mailbox address
 * (`from` = the mailbox, never the member's own address). Its Reply-To is a
 * one-off relay address `reply+<token>@<relay domain>`; the provider records
 * which member sent it so `resolveReply(address)` can map a reply back to that
 * member. A relay address belongs to the mailbox it was issued for.
 *
 * Authorisation lives in the provider, not only in callers: `actor` is the
 * member id, and send, listMessages and getMessage refuse (`forbidden`) an
 * actor who is not assigned to the mailbox, and a mailbox with `canSend`
 * false cannot send. An address that is not a mailbox is `not_found`. This
 * means a provider does reveal, to a caller who asks about a specific
 * address, whether it is a mailbox; the GraphQL module maps both to "not
 * found" so members cannot probe addresses.
 *
 * Messages are read-only metadata plus a short preview. Full bodies and
 * attachments stay in the mail server and are read over IMAP/JMAP by clients.
 */

export const INTERFACE_ID = 'mail/v1';

export const CAPABILITY_KEYS = Object.freeze(['send', 'inbox', 'listserv']);

export class MailError extends Error {
  /** @param {'validation'|'not_found'|'forbidden'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'MailError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const bad = (m) => new MailError('validation', m);
const ADDRESS_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export function normalizeAddress(value, what = 'address') {
  if (typeof value !== 'string') throw bad(`${what} must be a string`);
  const v = value.trim().toLowerCase();
  if (!ADDRESS_RE.test(v)) throw bad(`${what} is not an email address`);
  return v;
}

function addressList(list, what, { required }) {
  if (list === undefined || list === null) {
    if (required) throw bad(`${what} is required`);
    return [];
  }
  if (!Array.isArray(list)) throw bad(`${what} must be an array`);
  if (required && list.length === 0) throw bad(`${what} is required`);
  if (list.length > 50) throw bad(`${what} has more than 50 recipients`);
  return [...new Set(list.map((a) => normalizeAddress(a, `${what} entry`)))];
}

export function normalizeMessage(message) {
  if (!message || typeof message !== 'object') throw bad('message must be an object');
  const to = addressList(message.to, 'to', { required: true });
  const cc = addressList(message.cc, 'cc', { required: false });
  if (typeof message.subject !== 'string' || !message.subject.trim()) throw bad('subject is required');
  if (/[\r\n]/.test(message.subject)) throw bad('subject must be a single line');
  if (message.subject.length > 255) throw bad('subject is longer than 255 characters');
  if (typeof message.text !== 'string' || !message.text.trim()) throw bad('text is required');
  if (message.text.length > 200_000) throw bad('text is longer than 200000 characters');
  const out = { to, cc, subject: message.subject.trim(), text: message.text };
  if (message.html !== undefined && message.html !== null) {
    if (typeof message.html !== 'string') throw bad('html must be a string');
    out.html = message.html;
  }
  if (message.inReplyTo !== undefined && message.inReplyTo !== null) {
    if (typeof message.inReplyTo !== 'string' || /[\r\n\s]/.test(message.inReplyTo)) throw bad('inReplyTo must be a message id without whitespace');
    out.inReplyTo = message.inReplyTo;
  }
  return out;
}

export function requireActor(opts) {
  const a = opts?.actor;
  if (typeof a !== 'string' || !a.trim()) throw bad('actor (the member id) is required');
  return a.trim();
}

export const MAIL_METHODS = Object.freeze([
  'capabilities',
  'listMailboxes',
  'send',
  'resolveReply',
  'listMessages',
  'getMessage',
  'listservMembers',
  'listservStatus',
  'listservSubscribe',
  'listservUnsubscribe',
]);

export function assertMailService(service) {
  for (const m of MAIL_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`mail/v1 service is missing ${m}()`);
  }
  return service;
}

/**
 * Commons Listserv Module — durable fan-out planning over the directory.
 *
 * Resolves list subscribers for a silo, deduplicates recipient addresses, and
 * enqueues one durable `listserv.deliver` job per recipient.
 *
 * @license AGPL-3.0-or-later
 */

import { createHash } from 'node:crypto';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^</, '')
    .replace(/>$/, '')
    .toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function normalizeActor(actor) {
  if (typeof actor === 'string' && actor.trim()) return actor.trim();
  if (actor !== null && typeof actor === 'object') {
    for (const key of ['email', 'username', 'id', 'name']) {
      if (isNonEmptyString(actor[key])) return actor[key].trim();
    }
  }
  return 'system';
}

function cleanLine(value) {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim() : '';
}

function recipientEmailOf(entry) {
  if (typeof entry === 'string') return normalizeEmail(entry);
  if (entry === null || typeof entry !== 'object') return null;
  return (
    normalizeEmail(entry.email) ||
    normalizeEmail(entry.mail) ||
    normalizeEmail(entry.emailAddress) ||
    normalizeEmail(entry.address)
  );
}

/**
 * Create the listserv module.
 *
 * @param {{
 *   jobs: { enqueue: (type: string, payload: unknown, opts?: object) => object },
 *   directory: { search: (query: { silo?: string }) => Array<object> | Promise<Array<object>> }
 * }} deps
 */
export function createListservModule({ jobs, directory } = {}) {
  if (!jobs || typeof jobs.enqueue !== 'function') {
    throw new TypeError('createListservModule requires jobs.enqueue');
  }
  if (!directory || typeof directory.search !== 'function') {
    throw new TypeError('createListservModule requires directory.search');
  }

  /**
   * Plan and enqueue a listserv post fan-out.
   *
   * @param {{
   *   listName: string,
   *   silo?: string,
   *   subject?: string,
   *   body?: string,
   *   actor?: unknown
   * }} input
   */
  async function planFanout(input = {}) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new TypeError('planFanout requires an object');
    }
    const listName = isNonEmptyString(input.listName) ? input.listName.trim() : '';
    if (!listName) {
      throw new TypeError('listName is required');
    }
    const silo = typeof input.silo === 'string' ? input.silo.trim() : '';
    const subject = cleanLine(input.subject);
    const body =
      input.body === undefined || input.body === null
        ? ''
        : typeof input.body === 'string'
          ? input.body
          : String(input.body);
    const actor = normalizeActor(input.actor);

    const found = await directory.search({ silo });
    const entries = Array.isArray(found) ? found : [];

    const seen = new Set();
    const recipients = [];
    for (const entry of entries) {
      const email = recipientEmailOf(entry);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      recipients.push(email);
    }

    const fingerprint = createHash('sha256')
      .update(JSON.stringify([listName, silo, subject, body, actor]))
      .digest('hex')
      .slice(0, 16);

    const enqueued = [];
    for (const to of recipients) {
      const payload = {
        listName,
        list: listName,
        silo: silo || null,
        to,
        recipient: to,
        subject,
        body,
        actor,
      };
      const job = jobs.enqueue('listserv.deliver', payload, {
        idempotencyKey: `listserv:deliver:${listName}:${to}:${fingerprint}`,
        maxAttempts: 5,
      });
      if (job) enqueued.push(job);
    }

    return {
      listName,
      silo: silo || null,
      subject,
      body,
      actor,
      recipients,
      recipientEmails: [...recipients],
      count: recipients.length,
      enqueuedCount: enqueued.length,
      jobs: enqueued,
      jobIds: enqueued.map((job) => job.id),
    };
  }

  return { planFanout };
}

export default createListservModule;

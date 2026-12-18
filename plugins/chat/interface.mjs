// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * chat/v1: group chat rooms, their text messages, and whether a call is on.
 *
 * Text and call status only. Audio, video, screen sharing and recording are
 * media, and stay in the chat product's own clients; this interface does not
 * carry them and a provider must not pretend to.
 *
 * A provider exposes a `chat` service with these async methods:
 *
 *   capabilities()                                  -> Capabilities
 *   listRooms()                                     -> Room[]
 *   getRoom(roomId)                                 -> Room            (throws not_found)
 *   listMessages(roomId, { limit?, before? })       -> { messages: Message[], nextCursor: string|null }
 *   post(roomId, text, opts)                        -> Message
 *   callStatus(roomId)                              -> CallStatus
 *
 * Shapes:
 *   Room        { id, name, groups: string[] }
 *   Message     { id, author: { id, displayName }, text, postedAt, system: boolean }
 *   CallStatus  { active: boolean, startedAt: string|null, participantCount: number|null }
 *
 * Messages come back oldest first within a page; pages walk backwards in
 * time. `nextCursor` is passed as `before` to get the next older page, and is
 * null when there is nothing older. `limit` is 1..100 (default 50).
 *
 * `post` options: `{ actor?: string }`. A provider that posts as one service
 * account reports `capabilities().actorAttribution === false` and refuses an
 * `actor` with `unsupported` rather than ignoring it; callers that need
 * messages to be attributed to a member must not call it then.
 *
 * Text is plain text, 1..32000 characters, not blank.
 */

export const INTERFACE_ID = 'chat/v1';

export const CAPABILITY_KEYS = Object.freeze(['post', 'actorAttribution', 'callStatus']);

export const MAX_MESSAGE_CHARS = 32000;

export class ChatError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'ChatError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const bad = (m) => new ChatError('validation', m);

export function normalizeText(text) {
  if (typeof text !== 'string') throw bad('text must be a string');
  if (!text.trim()) throw bad('text must not be blank');
  if (text.length > MAX_MESSAGE_CHARS) throw bad(`text is longer than ${MAX_MESSAGE_CHARS} characters`);
  return text;
}

export function normalizePage({ limit, before } = {}) {
  const l = limit === undefined ? 50 : limit;
  if (!Number.isInteger(l) || l < 1 || l > 100) throw bad('limit must be an integer from 1 to 100');
  if (before !== undefined && before !== null && !/^\d{1,15}$/.test(String(before))) throw bad('before is not a valid cursor');
  return { limit: l, before: before === undefined || before === null ? null : String(before) };
}

export const CHAT_METHODS = Object.freeze(['capabilities', 'listRooms', 'getRoom', 'listMessages', 'post', 'callStatus']);

export function assertChatService(service) {
  for (const m of CHAT_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`chat/v1 service is missing ${m}()`);
  }
  return service;
}

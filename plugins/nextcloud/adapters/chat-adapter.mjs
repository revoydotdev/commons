// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * chat/v1 over the Nextcloud Talk (spreed) OCS API: rooms, text messages and
 * call status. No media: nothing here joins, records or relays a call.
 *
 *   const chat = createNextcloudChat({ baseUrl, user, password, fetch });
 *
 * `user` is a service account that is a participant of the rooms to expose.
 * Room ids are Talk room tokens; message ids are Talk message ids. Only group
 * and public rooms are listed (Talk room types 2 and 3); one-to-one rooms are
 * personal and never listed. `room.groups` comes from the room's group
 * participants.
 *
 * Declared gap, refused rather than faked:
 *  - actorAttribution: posts are made by the service account, so Talk shows
 *    that account as the author. An `actor` is refused; callers that need
 *    member-attributed messages must not use this adapter to post.
 *
 * Unverified against a live Talk (tested against a fake): that group-added
 * rooms list their groups as `actorType: groups` participants, that
 * `hasCall`/`callStartTime` are present on the room list, and `GET
 * /call/{token}` returning the in-call participants.
 */

import { ChatError, normalizeText, normalizePage } from '../../chat/interface.mjs';
import { createNcClient } from './client.mjs';

export const UNSUPPORTED = Object.freeze({
  actorAttribution: 'Talk shows the service account as the author; messages cannot be posted as a member',
});

const SPREED = '/ocs/v2.php/apps/spreed/api';

export function createNextcloudChat(config = {}) {
  const nc = createNcClient({ ...config, makeError: (c, m, d) => new ChatError(c, m, d) });

  async function rawRooms() {
    const data = await nc.json('GET', `${SPREED}/v4/room`, { ocs: true }, 'rooms');
    return (data ?? []).filter((r) => r.type === 2 || r.type === 3);
  }
  async function groupsOf(token) {
    const data = await nc.json('GET', `${SPREED}/v4/room/${encodeURIComponent(token)}/participants`, { ocs: true }, 'participants');
    return (data ?? []).filter((p) => p.actorType === 'groups').map((p) => String(p.actorId));
  }
  const toRoom = async (r) => ({ id: String(r.token), name: r.displayName ?? r.name, groups: await groupsOf(r.token) });

  const toMessage = (m) => ({
    id: String(m.id),
    author: { id: String(m.actorId ?? ''), displayName: m.actorDisplayName || String(m.actorId ?? '') },
    text: String(m.message ?? ''),
    postedAt: new Date(Number(m.timestamp) * 1000).toISOString(),
    system: Boolean(m.systemMessage),
  });

  const service = {
    async capabilities() {
      return { post: true, actorAttribution: false, callStatus: true, unsupported: { ...UNSUPPORTED } };
    },
    async listRooms() {
      return Promise.all((await rawRooms()).map(toRoom));
    },
    async getRoom(roomId) {
      const r = (await rawRooms()).find((x) => String(x.token) === String(roomId));
      if (!r) throw new ChatError('not_found', `room ${roomId} not found`);
      return toRoom(r);
    },
    async listMessages(roomId, page = {}) {
      const { limit, before } = normalizePage(page);
      const res = await nc.raw('GET', `${SPREED}/v1/chat/${encodeURIComponent(roomId)}`, {
        headers: { accept: 'application/json', 'OCS-APIRequest': 'true' },
        query: { format: 'json', lookIntoFuture: '0', limit: String(limit + 1), setReadMarker: '0', ...(before ? { lastKnownMessageId: before } : {}) },
      });
      if (res.status === 304) return { messages: [], nextCursor: null }; // Talk answers 304 for "nothing here"
      if (res.status === 404) throw new ChatError('not_found', `room ${roomId} not found`);
      if (!res.ok) throw new ChatError('upstream', `Nextcloud ${res.status} reading messages`);
      let data;
      try {
        data = JSON.parse(res.text())?.ocs?.data ?? [];
      } catch {
        throw new ChatError('upstream', 'Nextcloud returned a non-JSON chat body');
      }
      const newestFirst = [...data].sort((a, b) => Number(b.id) - Number(a.id));
      const more = newestFirst.length > limit;
      const kept = newestFirst.slice(0, limit);
      return { messages: kept.reverse().map(toMessage), nextCursor: more ? String(kept[0].id) : null };
    },
    async post(roomId, text, opts = {}) {
      const t = normalizeText(text);
      if (opts.actor !== undefined) throw new ChatError('unsupported', UNSUPPORTED.actorAttribution);
      const data = await nc.json('POST', `${SPREED}/v1/chat/${encodeURIComponent(roomId)}`, { ocs: true, body: { message: t } }, `room ${roomId}`);
      return toMessage(data);
    },
    async callStatus(roomId) {
      const r = (await rawRooms()).find((x) => String(x.token) === String(roomId));
      if (!r) throw new ChatError('not_found', `room ${roomId} not found`);
      if (!r.hasCall) return { active: false, startedAt: null, participantCount: 0 };
      const inCall = await nc.json('GET', `${SPREED}/v4/call/${encodeURIComponent(roomId)}`, { ocs: true }, 'call').catch((e) => {
        if (e instanceof ChatError && e.code === 'not_found') return null;
        throw e;
      });
      return {
        active: true,
        startedAt: r.callStartTime ? new Date(Number(r.callStartTime) * 1000).toISOString() : null,
        participantCount: Array.isArray(inCall) ? inCall.length : null,
      };
    },
  };
  return service;
}

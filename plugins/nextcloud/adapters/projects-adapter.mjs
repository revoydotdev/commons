// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * projects/v1 over Nextcloud, the way the platform already uses it.
 *
 *   const projects = createNextcloudProjects({ baseUrl, user, password, fetch,
 *     siloPrefix: 'proj-', excludeGroups: ['proj-admin', 'proj-superadmin'],
 *     links: { podcast: { boardIds: ['12'] } } });
 *
 * A project is a `proj-<slug>` group. The silo runner creates, per project, a
 * Groupfolder, a Collective, a Talk room, optionally a Deck board and a shared
 * calendar, all named after the project. This adapter reads that bundle:
 *
 *  - name:      the Groupfolder mount point whose groups include the project
 *               group, else the slug.
 *  - members:   the group's users; tier is `chair` if in `chair-<slug>`,
 *               `active` if in `tier-active-<slug>`, else `observer`
 *               (the portal's tier groups).
 *  - links:     Groupfolder (by group), Deck board / Collective / Talk room
 *               (by name equal to the project name), calendar (by CalDAV share
 *               to the project group, else by name). `config.links[slug]`
 *               overrides any of them explicitly, which is the way to link a
 *               board whose title differs.
 *  - boards:    Deck REST v1.1; a column is a Deck stack.
 *
 * Declared gaps, refused or absent rather than faked:
 *  - provisioning and membership/tier writes are not part of this interface
 *    (the silo runner and the portal own them).
 *  - Linking by name is a convention, not a Nextcloud relation. If a project
 *    is renamed in one place only, its links silently become null; they are
 *    never guessed.
 *  - Talk and Calendar are optional apps: if their endpoints answer 404 the
 *    link is null, which is "no such link", not "unknown".
 *
 * Unverified against a live Nextcloud (tested against a fake): that the
 * provisioning OCS `GET /cloud/groups/{id}` answers 404 for an unknown group,
 * that the service account can read every project's Deck board, and the Deck
 * `reorder` call's order semantics on NC 34.
 */

import { ProjectsError, normalizeCardInput } from '../../projects/interface.mjs';
import { createNcClient, xmlBlocks, xmlText } from './client.mjs';

export const UNSUPPORTED = Object.freeze({});

const DECK = '/index.php/apps/deck/api/v1.1';
const isNotFound = (e) => e instanceof ProjectsError && e.code === 'not_found';

export function createNextcloudProjects(config = {}) {
  const nc = createNcClient({ ...config, makeError: (c, m, d) => new ProjectsError(c, m, d) });
  const prefix = (config.siloPrefix ?? 'proj-').toLowerCase();
  const excluded = new Set((config.excludeGroups ?? ['proj-admin', 'proj-superadmin']).map((g) => g.toLowerCase()));
  const tierActivePrefix = config.tierActivePrefix ?? 'tier-active-';
  const chairPrefix = config.chairPrefix ?? 'chair-';
  const overrides = config.links ?? {};

  const isProjectGroup = (g) => g.toLowerCase().startsWith(prefix) && !excluded.has(g.toLowerCase()) && g.length > prefix.length;
  const slugOf = (g) => g.slice(prefix.length);
  const ocs = (path, opts, what) => nc.json('GET', `/ocs/v2.php${path}`, { ocs: true, ...opts }, what);
  const optional = async (p, fallback) => {
    try {
      return await p;
    } catch (e) {
      if (isNotFound(e)) return fallback;
      throw e;
    }
  };

  async function allProjectGroups() {
    const data = await ocs('/cloud/groups', { query: { search: prefix, limit: '500' } }, 'groups');
    return (data?.groups ?? []).filter(isProjectGroup);
  }

  async function sources() {
    const [folders, boards, collectives, rooms, calendars] = await Promise.all([
      nc.json('GET', '/ocs/v2.php/apps/groupfolders/folders', { ocs: true }, 'group folders'),
      optional(nc.json('GET', `${DECK}/boards`, {}, 'boards'), []),
      optional(nc.json('GET', '/ocs/v2.php/apps/collectives/api/v1.0/collectives', { ocs: true }, 'collectives'), { collectives: [] }),
      optional(nc.json('GET', '/ocs/v2.php/apps/spreed/api/v4/room', { ocs: true }, 'rooms'), []),
      listCalendars(),
    ]);
    return {
      folders: Object.values(folders ?? {}),
      boards: (boards ?? []).filter((b) => !b.archived && !b.deletedAt),
      collectives: collectives?.collectives ?? [],
      rooms: rooms ?? [],
      calendars,
    };
  }

  async function listCalendars() {
    const res = await nc.raw('PROPFIND', `/remote.php/dav/calendars/${encodeURIComponent(nc.user)}/`, {
      headers: { depth: '1', 'content-type': 'application/xml' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:displayname/><d:resourcetype/><oc:invite/></d:prop></d:propfind>',
    });
    if (res.status === 404) return [];
    if (!res.ok) throw new ProjectsError('upstream', `Nextcloud ${res.status} reading calendars`);
    return xmlBlocks(res.text(), 'response')
      .filter((r) => /<(?:[\w-]+:)?calendar\b/.test(xmlBlocks(r, 'resourcetype')[0] ?? ''))
      .map((r) => {
        const href = xmlText(r, 'href') ?? '';
        const uri = decodeURIComponent(href.replace(/\/+$/, '').split('/').pop());
        const groups = xmlBlocks(r, 'user')
          .map((u) => /principals\/groups\/([^<]+)/.exec(xmlText(u, 'href') ?? '')?.[1])
          .filter(Boolean)
          .map(decodeURIComponent);
        return { uri, name: xmlText(r, 'displayname') ?? uri, groups };
      });
  }

  function build(group, src) {
    const slug = slugOf(group);
    const folder = src.folders.find((f) => Object.keys(f.groups ?? {}).includes(group));
    const name = folder?.mount_point ?? slug;
    const byName = (list, key) => list.filter((x) => x[key] === name);
    const o = overrides[slug] ?? {};
    const room = byName(src.rooms, 'name')[0];
    const links = {
      folderId: o.folderId ?? (folder ? String(folder.id) : null),
      boardIds: o.boardIds ?? byName(src.boards, 'title').map((b) => String(b.id)),
      roomId: o.roomId ?? (room ? String(room.token) : null),
      calendarIds: o.calendarIds ?? src.calendars.filter((c) => c.groups.includes(group) || c.name === name).map((c) => c.uri),
      collectiveId: o.collectiveId ?? (byName(src.collectives, 'name')[0] ? String(byName(src.collectives, 'name')[0].id) : null),
    };
    return { id: slug, name, group, links };
  }

  async function userGroups(uid) {
    const data = await ocs(`/cloud/users/${encodeURIComponent(uid)}/groups`, {}, 'user').catch((e) => {
      if (isNotFound(e)) return { groups: [] };
      throw e;
    });
    return data?.groups ?? [];
  }

  async function getProject(projectId) {
    if (typeof projectId !== 'string' || !projectId) throw new ProjectsError('validation', 'projectId is required');
    const group = `${prefix}${projectId}`;
    if (!isProjectGroup(group)) throw new ProjectsError('not_found', `project ${projectId} not found`);
    await ocs(`/cloud/groups/${encodeURIComponent(group)}`, {}, `project ${projectId}`);
    return build(group, await sources());
  }

  async function groupUsers(group) {
    const data = await optional(ocs(`/cloud/groups/${encodeURIComponent(group)}`, {}, group), { users: [] });
    return data?.users ?? [];
  }

  async function boardStacks(projectId, boardId) {
    const p = await getProject(projectId);
    if (!p.links.boardIds.includes(String(boardId))) throw new ProjectsError('not_found', `board ${boardId} is not part of project ${projectId}`);
    const stacks = await nc.json('GET', `${DECK}/boards/${encodeURIComponent(boardId)}/stacks`, {}, `board ${boardId}`);
    return { project: p, stacks: stacks ?? [] };
  }

  const toCard = (c, stackId, pos) => ({
    id: String(c.id),
    title: c.title,
    description: c.description ?? '',
    dueDate: c.duedate ? new Date(c.duedate).toISOString() : null,
    columnId: String(stackId),
    position: Number.isInteger(c.order) ? c.order : pos,
  });

  const service = {
    async capabilities() {
      return { boards: true, cardMove: true, unsupported: { ...UNSUPPORTED } };
    },
    async listProjects({ memberOf } = {}) {
      const groups = memberOf ? (await userGroups(memberOf)).filter(isProjectGroup) : await allProjectGroups();
      if (groups.length === 0) return [];
      const src = await sources();
      return groups.sort().map((g) => build(g, src));
    },
    getProject,
    async listMembers(projectId) {
      const p = await getProject(projectId);
      const [users, chairs, actives] = await Promise.all([
        groupUsers(p.group),
        groupUsers(`${chairPrefix}${p.id}`),
        groupUsers(`${tierActivePrefix}${p.id}`),
      ]);
      const chairSet = new Set(chairs);
      const activeSet = new Set(actives);
      return [...new Set([...users, ...chairs, ...actives])].sort().map((id) => ({
        id,
        tier: chairSet.has(id) ? 'chair' : activeSet.has(id) ? 'active' : 'observer',
      }));
    },
    async listBoards(projectId) {
      const p = await getProject(projectId);
      const boards = await optional(nc.json('GET', `${DECK}/boards`, {}, 'boards'), []);
      return p.links.boardIds.map((id) => boards.find((b) => String(b.id) === id)).filter(Boolean).map((b) => ({ id: String(b.id), title: b.title }));
    },
    async getBoard(projectId, boardId) {
      const { stacks } = await boardStacks(projectId, boardId);
      const boards = await nc.json('GET', `${DECK}/boards`, {}, 'boards');
      const meta = boards.find((b) => String(b.id) === String(boardId));
      return {
        id: String(boardId),
        title: meta?.title ?? String(boardId),
        columns: [...stacks]
          .sort((a, b) => a.order - b.order)
          .map((s) => ({
            id: String(s.id),
            title: s.title,
            cards: [...(s.cards ?? [])].filter((c) => !c.archived).sort((a, b) => a.order - b.order).map((c, i) => toCard(c, s.id, i)),
          })),
      };
    },
    async createCard(projectId, boardId, columnId, card) {
      const input = normalizeCardInput(card);
      const { stacks } = await boardStacks(projectId, boardId);
      const stack = stacks.find((s) => String(s.id) === String(columnId));
      if (!stack) throw new ProjectsError('not_found', `column ${columnId} is not on board ${boardId}`);
      const made = await nc.json(
        'POST',
        `${DECK}/boards/${encodeURIComponent(boardId)}/stacks/${encodeURIComponent(stack.id)}/cards`,
        { body: { title: input.title, description: input.description, type: 'plain', order: (stack.cards ?? []).length, duedate: input.dueDate } },
        'card',
      );
      return toCard({ ...made, description: input.description, duedate: input.dueDate }, stack.id, (stack.cards ?? []).length);
    },
    async moveCard(projectId, boardId, cardId, { toColumnId, position } = {}) {
      if (position !== undefined && (!Number.isInteger(position) || position < 0)) throw new ProjectsError('validation', 'position must be a non-negative integer');
      const { stacks } = await boardStacks(projectId, boardId);
      const from = stacks.find((s) => (s.cards ?? []).some((c) => String(c.id) === String(cardId) && !c.archived));
      if (!from) throw new ProjectsError('not_found', `card ${cardId} is not on board ${boardId}`);
      const to = stacks.find((s) => String(s.id) === String(toColumnId));
      if (!to) throw new ProjectsError('not_found', `column ${toColumnId} is not on board ${boardId}`);
      await nc.json(
        'PUT',
        `${DECK}/boards/${encodeURIComponent(boardId)}/stacks/${encodeURIComponent(from.id)}/cards/${encodeURIComponent(cardId)}/reorder`,
        { body: { stackId: Number(to.id), order: position ?? (to.cards ?? []).length } },
        'card move',
      );
      const board = await service.getBoard(projectId, boardId);
      return board.columns.flatMap((c) => c.cards).find((c) => c.id === String(cardId));
    },
    async deleteCard(projectId, boardId, cardId) {
      const { stacks } = await boardStacks(projectId, boardId);
      const from = stacks.find((s) => (s.cards ?? []).some((c) => String(c.id) === String(cardId) && !c.archived));
      if (!from) throw new ProjectsError('not_found', `card ${cardId} is not on board ${boardId}`);
      await nc.json('DELETE', `${DECK}/boards/${encodeURIComponent(boardId)}/stacks/${encodeURIComponent(from.id)}/cards/${encodeURIComponent(cardId)}`, {}, 'card');
    },
  };
  return service;
}

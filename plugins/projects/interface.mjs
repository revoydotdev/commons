// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * projects/v1: the projects a member belongs to, who is in them and in what
 * role, what they link to, and their boards.
 *
 * A provider exposes a `projects` service with these async methods:
 *
 *   capabilities()                                         -> Capabilities
 *   listProjects({ memberOf? })                            -> Project[]
 *   getProject(projectId)                                  -> Project         (throws not_found)
 *   listMembers(projectId)                                 -> Member[]
 *   listBoards(projectId)                                  -> BoardSummary[]
 *   getBoard(projectId, boardId)                           -> Board
 *   createCard(projectId, boardId, columnId, card)         -> Card
 *   moveCard(projectId, boardId, cardId, { toColumnId, position? }) -> Card
 *   deleteCard(projectId, boardId, cardId)                 -> void
 *
 * Shapes:
 *   Project      { id, name, group, links: Links }
 *   Links        { folderId, boardIds[], roomId, calendarIds[], collectiveId }
 *                each link is null / [] when the project has none. The ids are
 *                the ids the files/v1, chat/v1 and calendar/v1 providers use,
 *                so a gateway link module can join across capabilities.
 *   Member       { id, tier: 'chair' | 'active' | 'observer' }
 *   BoardSummary { id, title }
 *   Board        { id, title, columns: [{ id, title, cards: Card[] }] }
 *   Card         { id, title, description, dueDate, columnId, position }
 *   card input   { title, description?, dueDate? }  dueDate is ISO 8601 or null
 *
 * `listProjects({ memberOf })` returns only projects that member belongs to;
 * without it the provider returns every project (an operator view; callers
 * must scope it themselves). Board operations take the project id and only
 * reach boards linked to that project: a board id from another project is
 * not_found, not a leak.
 *
 * Semantics (see conformance.mjs):
 *  - Tiers are read-only here: membership and tiers belong to the portal's
 *    group model. A provider that cannot write them says so in
 *    capabilities().unsupported and this interface has no write methods for
 *    them. Creating a project is likewise a provisioning job, not part of
 *    this interface.
 *  - A column, card or board id that is not on the named board and project is
 *    not_found (for createCard and moveCard too), never a leak or a silent no-op.
 */

export const INTERFACE_ID = 'projects/v1';

export const TIERS = Object.freeze(['chair', 'active', 'observer']);

export const CAPABILITY_KEYS = Object.freeze(['boards', 'cardMove']);

export class ProjectsError extends Error {
  /** @param {'validation'|'not_found'|'conflict'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'ProjectsError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const bad = (m) => new ProjectsError('validation', m);

export function normalizeCardInput(card) {
  if (!card || typeof card !== 'object') throw bad('card must be an object');
  if (typeof card.title !== 'string' || !card.title.trim()) throw bad('card.title is required');
  if (card.title.length > 255) throw bad('card.title is longer than 255 characters');
  const out = { title: card.title.trim(), description: '', dueDate: null };
  if (card.description !== undefined && card.description !== null) {
    if (typeof card.description !== 'string') throw bad('card.description must be a string');
    out.description = card.description;
  }
  if (card.dueDate !== undefined && card.dueDate !== null) {
    const ms = typeof card.dueDate === 'string' ? Date.parse(card.dueDate) : NaN;
    if (Number.isNaN(ms)) throw bad('card.dueDate must be an ISO 8601 date-time');
    out.dueDate = new Date(ms).toISOString();
  }
  return out;
}

export const PROJECTS_METHODS = Object.freeze([
  'capabilities',
  'listProjects',
  'getProject',
  'listMembers',
  'listBoards',
  'getBoard',
  'createCard',
  'moveCard',
  'deleteCard',
]);

export function assertProjectsService(service) {
  for (const m of PROJECTS_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`projects/v1 service is missing ${m}()`);
  }
  return service;
}

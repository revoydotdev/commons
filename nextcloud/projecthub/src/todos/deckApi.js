// Deck REST API v1.0 as the signed-in user. Deck enforces the board ACL on
// every call; nothing here goes through a ProjectHub server endpoint.
import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'

const H = { headers: { 'OCS-APIRequest': 'true' } }
const base = (boardId, tail = '') => generateUrl(`/apps/deck/api/v1.0/boards/${boardId}${tail}`)
const data = (r) => r.data

export const getBoard = (boardId) => axios.get(base(boardId), H).then(data)
export const getStacks = (boardId) => axios.get(base(boardId, '/stacks'), H).then(data)

export const createStack = (boardId, title, order) => axios.post(base(boardId, '/stacks'), { title, order }, H).then(data)
export const updateStack = (boardId, stackId, title, order) => axios.put(base(boardId, `/stacks/${stackId}`), { title, order }, H).then(data)
export const deleteStack = (boardId, stackId) => axios.delete(base(boardId, `/stacks/${stackId}`), H).then(data)

const cardUrl = (boardId, stackId, cardId, tail = '') => base(boardId, `/stacks/${stackId}/cards${cardId ? `/${cardId}` : ''}${tail}`)

export const createCard = (boardId, stackId, { title, order, description = '', duedate = null }) =>
  axios.post(cardUrl(boardId, stackId), { title, type: 'plain', order, description, duedate }, H).then(data)

/** Deck's update needs title, type and owner every time; `done` and `archived` are optional. */
export function updateCard(boardId, card, patch = {}) {
  const body = {
    title: card.title,
    type: card.type || 'plain',
    owner: card.owner?.uid ?? card.owner,
    description: card.description ?? '',
    order: card.order,
    duedate: card.duedate ?? null,
    ...patch,
  }
  return axios.put(cardUrl(boardId, card.stackId, card.id), body, H).then(data)
}

// Deck 1.18 reads the TARGET stack from the URL (the body's stackId is shadowed by the
// route parameter), so a cross-column move must address /stacks/{toStackId}/...
export const moveCard = (boardId, card, toStackId, order) =>
  axios.put(cardUrl(boardId, toStackId, card.id, '/reorder'), { stackId: toStackId, order }, H).then(data)

// Deck soft-deletes: the card stays restorable from Deck's own "Deleted items" for a while.
export const deleteCard = (boardId, card) => axios.delete(cardUrl(boardId, card.stackId, card.id), H).then(data)

export const assignUser = (boardId, card, userId) =>
  axios.put(cardUrl(boardId, card.stackId, card.id, '/assignUser'), { userId, type: 0 }, H).then(data)
export const unassignUser = (boardId, card, userId) =>
  axios.put(cardUrl(boardId, card.stackId, card.id, '/unassignUser'), { userId, type: 0 }, H).then(data)

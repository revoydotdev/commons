import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'

export const WIDGETS = ['docs', 'todos', 'schedule', 'chat', 'files', 'activity', 'assignments']

export function fetchWidget(projectId, widget) {
  return axios.get(generateUrl(`/apps/projecthub/p/${projectId}/data/${widget}`)).then((r) => r.data)
}

// Several home widgets in one request. Resolves to { name: {ok:true, data} | {ok:false, error} }.
export function fetchWidgets(projectId, names) {
  return axios
    .get(generateUrl(`/apps/projecthub/api/p/${projectId}/widgets`), { params: { w: names.join(',') } })
    .then((r) => r.data.widgets)
}

const board = (projectId, tail = '') => generateUrl(`/apps/projecthub/api/p/${projectId}/board${tail}`)

export function fetchBoard(projectId, limit = 3, before = 0) {
  const params = before > 0 ? { limit, before } : { limit }
  return axios.get(board(projectId), { params }).then((r) => r.data)
}

export function fetchPost(projectId, postId) {
  return axios.get(board(projectId, `/post/${postId}`)).then((r) => r.data)
}

// notifyUids / notifyEveryone: who is emailed now besides "people who get every update".
// audience: 'active' (all active members) | 'specific' (notifyUids only); omitted = server default.
export function createPost(projectId, { subject, message, notifyUids = [], notifyEveryone = false, audience }) {
  const body = { subject, message, notifyUids, notifyEveryone }
  if (audience) body.audience = audience
  return axios.post(board(projectId, '/post'), body).then((r) => r.data)
}

export function fetchDraft(projectId) {
  return axios.get(board(projectId, '/draft')).then((r) => r.data.draft)
}

// Empty subject and message deletes the draft.
export function saveDraft(projectId, { subject, message, audience, picked }) {
  return axios.put(board(projectId, '/draft'), { subject, message, audience, picked }).then((r) => r.data.draft)
}

export function fetchNotifyOptions(projectId) {
  return axios.get(board(projectId, '/notify-options')).then((r) => r.data)
}

export function createComment(projectId, postId, text) {
  return axios.post(board(projectId, `/post/${postId}/comment`), { text }).then((r) => r.data)
}

export function deletePost(projectId, postId) {
  return axios.delete(board(projectId, `/post/${postId}`))
}

export function fetchHill(projectId) {
  return axios.get(generateUrl(`/apps/projecthub/api/p/${projectId}/hill`)).then((r) => r.data)
}

export function fetchTodosRef(projectId) {
  return axios.get(generateUrl(`/apps/projecthub/api/p/${projectId}/todos`)).then((r) => r.data)
}

// Column customisation: scoped hub endpoints (members only; the server resolves the board).
const colUrl = (projectId, rest = '') => generateUrl(`/apps/projecthub/api/p/${projectId}/columns${rest}`)
export const createColumn = (projectId, title) => axios.post(colUrl(projectId), { title }).then((r) => r.data)
export const renameColumn = (projectId, stackId, title) => axios.put(colUrl(projectId, `/${stackId}`), { title }).then((r) => r.data)
export const reorderColumn = (projectId, stackId, index) => axios.put(colUrl(projectId, `/${stackId}/order`), { index }).then((r) => r.data)
export const deleteColumn = (projectId, stackId, disposition, targetStackId) =>
  axios.delete(colUrl(projectId, `/${stackId}`), { params: { disposition, targetStackId: targetStackId || undefined } }).then((r) => r.data)

// Member management (owner/admin only; the server answers 403 otherwise).
const members = (projectId, tail = '') => generateUrl(`/apps/projecthub/api/p/${projectId}/members${tail}`)

export function fetchMemberCandidates(projectId, q = '') {
  return axios.get(members(projectId, '/candidates'), { params: { q } }).then((r) => r.data)
}

export function addMembers(projectId, uids) {
  return axios.post(members(projectId), { uids }).then((r) => r.data)
}

export function fetchProjectMembers(projectId) {
  return axios.get(members(projectId)).then((r) => r.data)
}

// DELETE carries the uids as query params; some proxies drop DELETE bodies.
export function removeMembers(projectId, uids) {
  return axios.delete(members(projectId), { params: { uids } }).then((r) => r.data)
}

// "I'd Like to Participate": the caller's own request / step back (server re-checks the tier).
const participation = (projectId, tail = '') => generateUrl(`/apps/projecthub/api/p/${projectId}/participation${tail}`)
export const fetchParticipation = (projectId) => axios.get(participation(projectId)).then((r) => r.data)
export const requestParticipation = (projectId) => axios.post(participation(projectId)).then((r) => r.data)
export const stepBackParticipation = (projectId) => axios.post(participation(projectId, '/step-back')).then((r) => r.data)

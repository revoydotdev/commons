import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'

/** patch: { notify?, email? } where email is a level or 'default' (reset) -> the updated group */
export function saveOption(id, patch) {
  return axios.put(generateUrl(`/apps/projecthub/api/options/${id}`), patch).then((r) => r.data)
}

/** -> { groups, email } (email is null while email settings are hidden) */
export function fetchOptions() {
  return axios.get(generateUrl('/apps/projecthub/api/options')).then((r) => r.data)
}

/** Batch: one level for every listed group (or `ids`) -> { groups, results: [{id, ok, error?}] } */
export function saveAllOptions(level, ids) {
  const body = ids ? { notify: level, ids } : { notify: level }
  return axios.put(generateUrl('/apps/projecthub/api/options'), body).then((r) => r.data)
}

/** Batch email level -> { groups, results: [{id, ok, error?, clamped?}] } */
export function saveAllEmail(level, ids) {
  return axios.put(generateUrl('/apps/projecthub/api/options'), { email: level, ids }).then((r) => r.data)
}

/**
 * Person-wide email settings: { global?: 'on'|'off', personalNow?: bool, nativeMail?: 'off' }
 * -> { email, nativeMailError? }
 */
export function saveEmailSettings(patch) {
  return axios.put(generateUrl('/apps/projecthub/api/options'), patch).then((r) => r.data)
}

// Admin (org-admins) endpoints for Manage groups.
const admin = (path) => generateUrl(`/apps/projecthub/api/admin/${path}`)

/** patch: { name?, category? } -> { group, renamed? } */
export function saveAdminGroup(id, patch) {
  return axios.put(admin(`groups/${id}`), patch).then((r) => r.data)
}

export function createCategory(label) {
  return axios.post(admin('categories'), { label }).then((r) => r.data)
}

export function renameCategory(key, label) {
  return axios.put(admin(`categories/${encodeURIComponent(key)}`), { label }).then((r) => r.data)
}

export function deleteCategory(key) {
  return axios.delete(admin(`categories/${encodeURIComponent(key)}`)).then((r) => r.data)
}

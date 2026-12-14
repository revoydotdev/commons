// Counts user writes so the shell can tell whether a cached tab might be stale.
// One request interceptor on the shared @nextcloud/axios instance; reads
// (including WebDAV PROPFIND/REPORT) never count.
import axios from '@nextcloud/axios'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT'])
let version = 0
let installed = false

export function isWrite(method) {
  return !READ_METHODS.has(String(method || 'get').toUpperCase())
}

export function installWriteTracker() {
  if (installed) return
  installed = true
  axios.interceptors.request.use((config) => {
    if (isWrite(config && config.method)) version++
    return config
  })
}

export function getWriteVersion() {
  return version
}

export function _resetWriteTrackerForTests() {
  version = 0
  installed = false
}

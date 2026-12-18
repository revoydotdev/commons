/**
 * Commons 0064: OCS calls of the "Screen a film" dialog (server: lib/Controller/CommonsScreeningController.php).
 * Every call resolves to the service's JSON status object; errors reject with an axios error whose
 * `response.data.ocs.data.error` is `{ code, message }`.
 */

import axios from '@nextcloud/axios'
import { generateOcsUrl } from '@nextcloud/router'

const base = (token) => generateOcsUrl('apps/spreed/api/v1/commons-screening/{token}', { token })

/**
 * @param {string} token conversation token
 * @param {number} fileId Nextcloud file id the admin picked
 */
export async function prepareMedia(token, fileId) {
	const response = await axios.post(base(token) + '/media', { fileId })
	return response.data.ocs.data
}

/**
 * @param {string} token conversation token
 * @param {string} mediaId from prepareMedia
 */
export async function getMedia(token, mediaId) {
	const response = await axios.get(base(token) + '/media/' + encodeURIComponent(mediaId))
	return response.data.ocs.data
}

/**
 * URL for <video src>: a streamed webm with Range support, no OCS envelope.
 *
 * @param {string} token conversation token
 * @param {string} mediaId from prepareMedia
 */
export function previewUrl(token, mediaId) {
	return base(token) + '/media/' + encodeURIComponent(mediaId) + '/preview'
}

/**
 * @param {string} token conversation token
 * @param {string} mediaId ready media
 * @param {number} countdownSeconds countdown the viewers see before the film
 */
export async function createScreening(token, mediaId, countdownSeconds = 5) {
	const response = await axios.post(base(token) + '/screenings', { mediaId, countdownSeconds })
	return response.data.ocs.data
}

/** @param {string} token conversation token */
export async function listScreenings(token) {
	const response = await axios.get(base(token) + '/screenings')
	return response.data.ocs.data?.screenings ?? []
}

/**
 * @param {string} token conversation token
 * @param {string} screeningId screening
 */
export async function getScreening(token, screeningId) {
	const response = await axios.get(base(token) + '/screenings/' + encodeURIComponent(screeningId))
	return response.data.ocs.data
}

/**
 * @param {string} token conversation token
 * @param {string} screeningId screening
 * @param {'start'|'pause'|'resume'|'seek'|'stop'} action what to do
 * @param {number} [positionSeconds] for seek
 */
export async function controlScreening(token, screeningId, action, positionSeconds) {
	const body = { action }
	if (action === 'seek') {
		body.positionSeconds = positionSeconds
	}
	const response = await axios.post(base(token) + '/screenings/' + encodeURIComponent(screeningId) + '/control', body)
	return response.data.ocs.data
}

/**
 * @param {unknown} error axios error
 * @return {{code:string, message:string}}
 */
export function apiError(error) {
	const e = error?.response?.data?.ocs?.data?.error
	if (e && typeof e.code === 'string') {
		return e
	}
	return { code: error?.response ? 'backend_error' : 'backend_unreachable', message: '' }
}

/**
 * Commons: decide whether a change of a room's recording status deserves a notice for the people
 * in the call. Pure and dependency free so it can be unit tested without a build.
 *
 * Status values mirror CALL.RECORDING in constants.ts:
 * OFF 0, VIDEO 1, AUDIO 2, VIDEO_STARTING 3, AUDIO_STARTING 4, FAILED 5.
 */

const OFF = 0
const VIDEO = 1
const AUDIO = 2
const VIDEO_STARTING = 3
const AUDIO_STARTING = 4
const FAILED = 5

const isRecording = (s) => s === VIDEO || s === AUDIO
const isStarting = (s) => s === VIDEO_STARTING || s === AUDIO_STARTING
const KNOWN = [OFF, VIDEO, AUDIO, VIDEO_STARTING, AUDIO_STARTING, FAILED]

/**
 * @param {number|undefined|null} previous status before the change; undefined means "first value seen"
 * @param {number|undefined|null} next status after the change
 * @return {'on'|'off'|'failed'|null} which notice to show, or null for none
 */
export function recordingNoticeFor(previous, next) {
	if (!KNOWN.includes(previous) || !KNOWN.includes(next) || previous === next) {
		return null
	}
	if (next === FAILED) {
		return 'failed'
	}
	if (isRecording(next)) {
		// A switch between VIDEO and AUDIO is still "on"; nothing changed for the listener.
		return isRecording(previous) ? null : 'on'
	}
	if (next === OFF) {
		return isRecording(previous) || isStarting(previous) ? 'off' : null
	}
	// *_STARTING: the notice follows once it is actually recording.
	return null
}

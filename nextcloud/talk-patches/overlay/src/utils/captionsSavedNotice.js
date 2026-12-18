/**
 * Commons 0089: when to tell people in a call that live captions are being saved as a transcript.
 * The captions service saves every sentence it shows to anyone (docs/infra/live-whisper/caption-transcripts),
 * so the notice is shown to a viewer who has captions on, and to everyone while the captions service is in the
 * call. The service joins as an internal signaling client; so does the recording server, which is why a call
 * that is being recorded (and already shows its own recording notice) does not count an internal client alone.
 * Pure ESM, no imports.
 */

/** Talk's CALL_RECORDING states that mean a recording is starting or running (video, audio, starting ×2). */
const RECORDING_STATES = new Set([1, 2, 3, 4])

/**
 * @param {object} state
 * @param {boolean} state.captionsOn this viewer has live captions on
 * @param {Array<{attributes?: {internal?: boolean}}>} [state.models] call participant models
 * @param {number} [state.callRecording] the conversation's callRecording state
 * @return {boolean}
 */
export function shouldShowCaptionsSavedNotice({ captionsOn, models, callRecording }) {
	if (captionsOn) {
		return true
	}
	if (RECORDING_STATES.has(Number(callRecording))) {
		return false
	}
	return Array.isArray(models) && models.some((m) => Boolean(m?.attributes?.internal))
}

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { recordingNoticeFor } from '../overlay/src/utils/recordingNotice.js'

const patch = fs.readFileSync(new URL('../patches/0019-in-call-recording-toggle.patch', import.meta.url), 'utf8')
const series = fs.readFileSync(new URL('../patches/series', import.meta.url), 'utf8')

const OFF = 0
const VIDEO = 1
const AUDIO = 2
const VIDEO_STARTING = 3
const AUDIO_STARTING = 4
const FAILED = 5
const ALL = [OFF, VIDEO, AUDIO, VIDEO_STARTING, AUDIO_STARTING, FAILED]
const recording = (s) => s === VIDEO || s === AUDIO
const starting = (s) => s === VIDEO_STARTING || s === AUDIO_STARTING

function expected(prev, next) {
	if (prev === next) return null
	if (next === FAILED) return 'failed'
	if (recording(next)) return recording(prev) ? null : 'on'
	if (next === OFF) return recording(prev) || starting(prev) ? 'off' : null
	return null
}

test('every pair of the six statuses gives the documented notice', () => {
	for (const prev of ALL) {
		for (const next of ALL) {
			assert.equal(recordingNoticeFor(prev, next), expected(prev, next), `${prev} -> ${next}`)
		}
	}
})

test('the spec examples', () => {
	assert.equal(recordingNoticeFor(OFF, AUDIO), 'on')
	assert.equal(recordingNoticeFor(AUDIO_STARTING, AUDIO), 'on')
	assert.equal(recordingNoticeFor(VIDEO_STARTING, VIDEO), 'on')
	assert.equal(recordingNoticeFor(AUDIO, OFF), 'off')
	assert.equal(recordingNoticeFor(AUDIO_STARTING, OFF), 'off')
	assert.equal(recordingNoticeFor(OFF, AUDIO_STARTING), null)
	assert.equal(recordingNoticeFor(OFF, VIDEO_STARTING), null)
	assert.equal(recordingNoticeFor(AUDIO_STARTING, FAILED), 'failed')
	assert.equal(recordingNoticeFor(AUDIO, FAILED), 'failed')
})

test('the first value seen (previous undefined) never shows a notice', () => {
	for (const next of [...ALL, undefined]) {
		assert.equal(recordingNoticeFor(undefined, next), null)
	}
	assert.equal(recordingNoticeFor(OFF, undefined), null)
	assert.equal(recordingNoticeFor(OFF, 99), null)
})

test('the patch is listed in the series and touches no PHP', () => {
	assert.match(series, /^0019-in-call-recording-toggle\.patch$/m)
	assert.doesNotMatch(patch, /^diff --git a\/lib\//m)
})

test('the toggle is mounted only in a call and uses the store actions with an audio request', () => {
	assert.match(patch, /<CallRecordingToggle v-if="isInCall" :token="token" \/>/)
	assert.equal((patch.match(/<CallRecordingToggle\b/g) ?? []).length, 1)
	assert.match(patch, /dispatch\('stopCallRecording', \{ token: props\.token \}\)/)
	assert.match(patch, /dispatch\('startCallRecording', \{ token: props\.token, callRecording: CALL\.RECORDING\.AUDIO \}\)/)
	assert.doesNotMatch(patch, /^\+.*callRecording: CALL\.RECORDING\.VIDEO[^_]/m)
})

test('the toggle reads ProjectHub and the conversation, and is never shown to others', () => {
	assert.match(patch, /\/apps\/projecthub\/api\/recording/)
	assert.match(patch, /data\?\.canManage === true/)
	assert.match(patch, /v-if="mayManage"/)
	assert.match(patch, /recordingConsent === CALL\.RECORDING_CONSENT\.ENABLED/)
	assert.match(patch, /Recording is not enabled for this group\. Enable it before the call so everyone is asked for consent\./)
	assert.match(patch, /t\('spreed', 'Start recording'\)/)
	assert.match(patch, /t\('spreed', 'Stop recording'\)/)
})

test('the three notices carry their exact copy', () => {
	for (const text of [
		'Recording is on', 'This call is now being recorded.',
		'Recording is off', 'This call is no longer being recorded.',
		'Recording failed', 'This call is not being recorded.',
	]) {
		assert.ok(patch.includes(`t('spreed', '${text}')`), text)
	}
})

test('the notice is mounted exactly once, in a call, and cleans up after itself', () => {
	assert.equal((patch.match(/<CallRecordingNotice\b/g) ?? []).length, 1)
	assert.match(patch, /<CallRecordingNotice v-if="isInCall" :token="token" \/>/)
	assert.doesNotMatch(patch, /useRecordingStatusSync/)
	assert.match(patch, /role="alertdialog"/)
	assert.match(patch, /aria-live="assertive"/)
	assert.match(patch, /DISMISS_AFTER_MS = 6000/)
	assert.match(patch, /onBeforeUnmount\(\(\) => \{[\s\S]*?removeEventListener\('keydown'[\s\S]*?dismiss\(\)/)
	assert.match(patch, /recordingNoticeFor\(previous, next\)/)
})

test('the menu no longer offers upstream start/stop recording', () => {
	assert.match(patch, /^-.*'Start recording'/m)
	assert.doesNotMatch(patch, /^\+.*<NcActionButton[\s\S]{0,80}startRecording/m)
})

test('a refused start restores the previous status and tells the initiator', () => {
	assert.match(patch, /previousCallRecording = context\.getters\.conversation\(token\)\?\.callRecording \?\? CALL\.RECORDING\.OFF/)
	assert.match(patch, /commit\('setCallRecording', \{ token, callRecording: previousCallRecording \}\)\s*\n\+\s*showError\(t\('spreed', 'Recording could not be started\.'\)\)\s*\n\+\s*return/)
})

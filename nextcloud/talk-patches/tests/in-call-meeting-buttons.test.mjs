// Commons 0066: when the Set Up a Meeting / Next Meeting buttons collapse into the menu during a call.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { collapseMeetingButtons, MEETING_BUTTONS_COLLAPSE_WIDTH, MEETING_ACTION_EVENT } = await import(
	pathToFileURL(join(root, 'overlay/src/utils/commonsMeetingButtons.js')).href,
)

test('outside a call the buttons never collapse', () => {
	assert.equal(collapseMeetingButtons(false, 390), false)
	assert.equal(collapseMeetingButtons(false, 1920), false)
})

test('in a call they collapse below the threshold only', () => {
	assert.equal(collapseMeetingButtons(true, MEETING_BUTTONS_COLLAPSE_WIDTH - 1), true)
	assert.equal(collapseMeetingButtons(true, MEETING_BUTTONS_COLLAPSE_WIDTH), false)
	assert.equal(collapseMeetingButtons(true, 1280), false)
})

test('before the first measurement the bar width is 0 and nothing collapses', () => {
	assert.equal(collapseMeetingButtons(true, 0), false)
})

test('the threshold and event name are stable', () => {
	assert.equal(MEETING_BUTTONS_COLLAPSE_WIDTH, 720)
	assert.equal(MEETING_ACTION_EVENT, 'talk:commons-meeting-action')
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
	copyTokens,
	PIP_CSS,
	PIP_TILE_CAP,
	PIP_TOKENS,
	pickPipTiles,
	pipSupported,
} from '../overlay/src/utils/participantsPip.js'

const patch = fs.readFileSync(new URL('../patches/0020-participants-floating-window.patch', import.meta.url), 'utf8')
const series = fs.readFileSync(new URL('../patches/series', import.meta.url), 'utf8')

const model = (peerId) => ({ attributes: { peerId } })
const models = (n) => Array.from({ length: n }, (_, i) => model(`p${i}`))
const ids = (list) => list.map((m) => m.attributes.peerId)

// --- helper ---------------------------------------------------------------------------------

test('the cap defaults to 4 and is exported', () => {
	assert.equal(PIP_TILE_CAP, 4)
	const { tiles, overflow } = pickPipTiles(models(7), [])
	assert.equal(tiles.length, 4)
	assert.equal(overflow, 3)
})

test('exactly the cap and fewer give no overflow', () => {
	assert.equal(pickPipTiles(models(4), []).overflow, 0)
	assert.deepEqual(ids(pickPipTiles(models(2), []).tiles), ['p0', 'p1'])
})

test('most recent speakers come first, then join order', () => {
	const speakers = [{ id: 'p5', active: true }, { id: 'p2', active: false }]
	const { tiles } = pickPipTiles(models(7), speakers, 4)
	assert.deepEqual(ids(tiles), ['p5', 'p2', 'p0', 'p1'])
})

test('speaker entries may be plain ids and unknown speakers are ignored', () => {
	const { tiles } = pickPipTiles(models(3), ['gone', 'p2'], 3)
	assert.deepEqual(ids(tiles), ['p2', 'p0', 'p1'])
})

test('a custom cap is honoured, including 0', () => {
	assert.equal(pickPipTiles(models(5), [], 2).overflow, 3)
	const none = pickPipTiles(models(5), [], 0)
	assert.equal(none.tiles.length, 0)
	assert.equal(none.overflow, 5)
})

test('inputs are not mutated', () => {
	const m = models(6)
	const s = [{ id: 'p4' }, { id: 'p1' }]
	const mSnap = JSON.stringify(m)
	const sSnap = JSON.stringify(s)
	const mRefs = [...m]
	pickPipTiles(m, s, 3)
	assert.equal(JSON.stringify(m), mSnap)
	assert.equal(JSON.stringify(s), sSnap)
	assert.deepEqual(m, mRefs)
})

test('empty and invalid input', () => {
	assert.deepEqual(pickPipTiles([], []), { tiles: [], overflow: 0 })
	assert.deepEqual(pickPipTiles(undefined, undefined), { tiles: [], overflow: 0 })
})

test('pipSupported with stubbed windows', () => {
	assert.equal(pipSupported({ documentPictureInPicture: { requestWindow() {} } }), true)
	assert.equal(pipSupported({}), false)
	assert.equal(pipSupported({ documentPictureInPicture: {} }), false)
	assert.equal(pipSupported(null), false)
	assert.equal(pipSupported(undefined), false)
})

test('PIP_TOKENS are custom properties and copyTokens keeps only the set ones', () => {
	assert.ok(PIP_TOKENS.length > 0)
	for (const token of PIP_TOKENS) assert.ok(token.startsWith('--'), token)
	const style = { getPropertyValue: (n) => (n === PIP_TOKENS[0] ? ' #111 ' : '') }
	assert.deepEqual(copyTokens(style), { [PIP_TOKENS[0]]: '#111' })
	assert.deepEqual(copyTokens(null), {})
})

test('PIP_CSS has no display:none and disables the ring transition for reduced motion', () => {
	assert.doesNotMatch(PIP_CSS, /display:\s*none/)
	assert.match(PIP_CSS, /prefers-reduced-motion: reduce/)
})

// --- the patch ------------------------------------------------------------------------------

const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const fileBody = (name) => {
	const start = patch.indexOf(`+++ b/${name}`)
	assert.ok(start >= 0, `${name} is not in the patch`)
	const next = patch.indexOf('\ndiff --git', start)
	return patch.slice(start, next < 0 ? undefined : next)
}

test('the patch is listed in the series and touches no PHP', () => {
	assert.match(series, /^0020-participants-floating-window\.patch$/m)
	assert.doesNotMatch(patch, /^diff --git a\/lib\//m)
})

test('the window is opened with requestWindow and cleaned up on pagehide', () => {
	const composable = fileBody('src/composables/useParticipantsPip.ts')
	assert.match(composable, /requestWindow\(/)
	assert.match(composable, /addEventListener\('pagehide'/)
})

test('the tile pairs increaseVisibleCounter with decreaseVisibleCounter and releases on unmount', () => {
	const tile = fileBody('src/components/CallView/ParticipantsPipTile.vue')
	assert.equal((tile.match(/\.increaseVisibleCounter\(\)/g) || []).length, 1)
	assert.equal((tile.match(/\.decreaseVisibleCounter\(\)/g) || []).length, 1)
	assert.match(tile, /beforeUnmount\(\) \{\n\+\t\tthis\.release\(\)/)
	// the increase is guarded by a held-blocker flag, the decrease clears it first
	assert.match(tile, /if \(this\.holdingBlocker\) \{\n\+\t\t\t\treturn/)
	assert.match(tile, /this\.holdingBlocker = null\n\+\t\t\tblocker\.decreaseVisibleCounter\(\)/)
})

test('the mute control is gated on PUBLISH_AUDIO', () => {
	const pip = fileBody('src/components/CallView/ParticipantsPip.vue')
	assert.match(pip, /PARTICIPANT\.PERMISSIONS\.PUBLISH_AUDIO/)
	assert.match(pip, /v-if="canPublishAudio"/)
})

test('setFocusBehavior is feature-detected and wrapped in try/catch', () => {
	const gsm = fileBody('src/utils/webrtc/simplewebrtc/getscreenmedia.js')
	assert.match(gsm, /typeof window\.CaptureController === 'function'/)
	assert.match(gsm, /typeof controller\.setFocusBehavior === 'function'/)
	assert.match(gsm, /try \{[\s\S]*setFocusBehavior[\s\S]*\} catch/)
})

test('every user-visible string goes through t(spreed, ...)', () => {
	for (const file of ['ParticipantsPip.vue', 'ParticipantsPipTile.vue']) {
		const body = fileBody(`src/components/CallView/${file}`)
		const template = body.slice(0, body.indexOf('<script>'))
		const text = template.replace(/<!--[\s\S]*?-->/g, '').replace(/<path[^>]*>/g, '')
		// no bare text node between tags other than mustache expressions
		const bare = [...text.matchAll(/>\s*\+?\s*([^<>{}\n+][^<>{}\n]*)\s*\n/g)].map((m) => m[1].trim()).filter(Boolean)
		assert.deepEqual(bare, [], `${file} has literal text: ${bare.join(' | ')}`)
	}
	for (const label of ['Show participants in a floating window', 'Floating participants window needs Chrome or Edge.', 'Show participants', 'Stop sharing', 'Return to call', 'Mute audio', 'Unmute audio']) {
		assert.ok(added.includes(`t('spreed', '${label}')`), `missing t('spreed', '${label}')`)
	}
	assert.ok(!/title="Floating/.test(added), 'title must come from t()')
})

test('no display:none and no new capture or subscription calls', () => {
	assert.doesNotMatch(added, /display:\s*none/)
	assert.doesNotMatch(added, /getUserMedia/)
	assert.doesNotMatch(added, /selectStream|updateSubscriptions|subscribeToDevices/)
	assert.doesNotMatch(added, /\bdocument\.(querySelector|getElementById|getElementsBy)/)
})

test('the Teleport mount exists exactly once, in CallView, and CallView closes on unmount', () => {
	assert.equal((added.match(/<Teleport /g) || []).length, 1)
	const callView = fileBody('src/components/CallView/CallView.vue')
	assert.match(callView, /<Teleport v-if="pip\.state\.container" :to="pip\.state\.container">/)
	assert.match(callView, /beforeUnmount\(\) \{\n\+\t\t\/\/[^\n]*\n\+\t\tthis\.pip\.close\(\)/)
	assert.match(callView, /openedForShare/)
})

test('the sharing success path tries the window and the prompt follows a blocked result', () => {
	const bar = fileBody('src/components/TopBar/TopBarMediaControls.vue')
	assert.match(bar, /open\(\{ forShare: true \}\) === 'blocked'/)
	assert.match(bar, /promptVisible = true/)
})

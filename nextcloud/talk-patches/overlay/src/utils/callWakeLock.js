/**
 * Commons 0086: hold a screen Wake Lock for as long as the viewer is in a call, so a phone does not
 * auto-lock and suspend the page (a suspended page drops the viewer from the call).
 * The browser releases the lock whenever the page is hidden, so it is requested again on becoming visible.
 * Every failure is swallowed: an unsupported or denied lock just means the screen may sleep as before.
 * Pure ESM, no imports.
 */

/**
 * @param {{ nav?: object, doc?: object }} [deps] navigator and document; injectable for tests
 * @return {{ start: () => void, stop: () => void }}
 */
export function createCallWakeLock({ nav = globalThis.navigator, doc = globalThis.document } = {}) {
	let active = false
	let sentinel = null
	let pending = false

	const acquire = () => {
		if (pending) {
			return
		}
		pending = true
		nav.wakeLock.request('screen').then((s) => {
			pending = false
			if (!active) {
				s.release().catch(() => {})
				return
			}
			sentinel = s
		}).catch(() => {
			pending = false
		})
	}

	const onVisibilityChange = () => {
		if (doc.visibilityState === 'visible' && active && (!sentinel || sentinel.released)) {
			acquire()
		}
	}

	return {
		start() {
			if (!nav?.wakeLock?.request || active) {
				return
			}
			active = true
			acquire()
			doc.addEventListener('visibilitychange', onVisibilityChange)
		},
		stop() {
			active = false
			doc.removeEventListener('visibilitychange', onVisibilityChange)
			sentinel?.release().catch(() => {})
			sentinel = null
		},
	}
}

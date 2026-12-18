/**
 * Commons 0070: the right sidebar's width is user-resizable, remembered per browser.
 *
 * Min 280 CSS px, default 360, max 50% of the viewport (and never below the min). Pure functions,
 * unit-tested in tests/sidebar-width.test.mjs.
 */

export const SIDEBAR_WIDTH_STORAGE_KEY = 'commons.sidebarWidth'
export const SIDEBAR_MIN_WIDTH = 280
export const SIDEBAR_DEFAULT_WIDTH = 360
export const SIDEBAR_MAX_RATIO = 0.5
// Arrow keys move by this much; Shift+arrow by the larger step.
export const SIDEBAR_KEY_STEP = 16
export const SIDEBAR_KEY_STEP_LARGE = 64

/**
 * @param {number} viewportWidth
 * @return {number} the largest width allowed in this viewport
 */
export function sidebarMaxWidth(viewportWidth) {
	const half = Math.floor((Number(viewportWidth) || 0) * SIDEBAR_MAX_RATIO)
	return Math.max(SIDEBAR_MIN_WIDTH, half)
}

/**
 * @param {number} width requested width (any value; non-numbers fall back to the default)
 * @param {number} viewportWidth
 * @return {number} width clamped to [min, max]
 */
export function clampSidebarWidth(width, viewportWidth) {
	const requested = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH
	return Math.round(Math.min(sidebarMaxWidth(viewportWidth), Math.max(SIDEBAR_MIN_WIDTH, requested)))
}

/**
 * Reads the saved width. Malformed or non-positive values are ignored (null), never thrown.
 *
 * @param {Storage|null} storage
 * @return {number|null}
 */
export function readSidebarWidth(storage) {
	let raw
	try {
		raw = storage?.getItem(SIDEBAR_WIDTH_STORAGE_KEY)
	} catch {
		return null
	}
	if (raw === null || raw === undefined || raw.trim() === '') {
		return null
	}
	const value = Number(raw)
	return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * @param {Storage|null} storage
 * @param {number} width
 */
export function writeSidebarWidth(storage, width) {
	try {
		storage?.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(width)))
	} catch {
		// Storage full or disabled: the width still applies for this page view.
	}
}

/**
 * The width to render: the saved one, clamped to the current viewport; the default when none is saved.
 *
 * @param {Storage|null} storage
 * @param {number} viewportWidth
 * @return {number}
 */
export function resolveSidebarWidth(storage, viewportWidth) {
	return clampSidebarWidth(readSidebarWidth(storage) ?? SIDEBAR_DEFAULT_WIDTH, viewportWidth)
}

/**
 * Keyboard resize on the handle. The handle sits on the sidebar's left edge, so ArrowLeft widens it.
 *
 * @param {number} current
 * @param {string} key KeyboardEvent.key
 * @param {boolean} shift
 * @param {number} viewportWidth
 * @return {number|null} the new width, or null when the key is not a resize key
 */
export function nextSidebarWidth(current, key, shift, viewportWidth) {
	const step = shift ? SIDEBAR_KEY_STEP_LARGE : SIDEBAR_KEY_STEP
	switch (key) {
		case 'ArrowLeft':
			return clampSidebarWidth(current + step, viewportWidth)
		case 'ArrowRight':
			return clampSidebarWidth(current - step, viewportWidth)
		case 'Home':
			return SIDEBAR_MIN_WIDTH
		case 'End':
			return sidebarMaxWidth(viewportWidth)
		default:
			return null
	}
}

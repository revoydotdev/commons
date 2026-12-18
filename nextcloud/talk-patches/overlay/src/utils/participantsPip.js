/**
 * Commons patch 0020: pure helpers for the floating participants window
 * (Document Picture-in-Picture). No DOM access beyond what is passed in, so
 * nextcloud/talk-patches/tests can run it without a build.
 */

/** Most video tiles shown in the window; more participants become a "+N" tile. */
export const PIP_TILE_CAP = 4

/**
 * Whether Document Picture-in-Picture exists (Chrome / Edge).
 *
 * @param {object} [win] the window to test, usually `window`
 * @return {boolean}
 */
export function pipSupported(win) {
	try {
		return !!win
			&& 'documentPictureInPicture' in win
			&& typeof win.documentPictureInPicture?.requestWindow === 'function'
	} catch {
		return false
	}
}

/**
 * Picks the participants to draw: most recent speakers first, then join order.
 * Neither input is modified.
 *
 * @param {Array} models call participant models, in join order
 * @param {Array} speakers speakers in recency order; entries are `{ id }` or the id itself
 * @param {number} [cap] most tiles to return
 * @return {{ tiles: Array, overflow: number }}
 */
export function pickPipTiles(models, speakers, cap = PIP_TILE_CAP) {
	const list = Array.isArray(models) ? models : []
	const order = new Map()
	;(Array.isArray(speakers) ? speakers : []).forEach((speaker, index) => {
		const id = speaker !== null && typeof speaker === 'object' ? speaker.id : speaker
		if (id !== undefined && !order.has(id)) {
			order.set(id, index)
		}
	})
	const rank = (model) => order.has(model?.attributes?.peerId) ? order.get(model.attributes.peerId) : Infinity
	const size = Math.max(0, Math.floor(Number.isFinite(cap) ? cap : PIP_TILE_CAP))

	const sorted = list
		.map((model, index) => ({ model, index, rank: rank(model) }))
		.sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank))
		.map((entry) => entry.model)

	return {
		tiles: sorted.slice(0, size),
		overflow: Math.max(0, sorted.length - size),
	}
}

/** Custom properties copied from the opener so the window keeps the dark call theme. */
export const PIP_TOKENS = [
	'--color-main-background',
	'--color-main-text',
	'--color-background-hover',
	'--color-background-dark',
	'--color-primary-element',
	'--color-primary-element-text',
	'--color-primary-element-hover',
	'--color-primary-light',
	'--color-text-maxcontrast',
	'--color-border',
	'--color-error',
	'--color-success',
	'--font-face',
	'--default-font-size',
	'--default-clickable-area',
	'--default-grid-baseline',
	'--border-radius-element',
	'--border-radius-large',
]

/**
 * Reads PIP_TOKENS from a computed style.
 *
 * @param {{ getPropertyValue: (name: string) => string }} computedStyle result of getComputedStyle()
 * @return {Record<string, string>} only the tokens that have a value
 */
export function copyTokens(computedStyle) {
	const out = {}
	for (const name of PIP_TOKENS) {
		const value = computedStyle?.getPropertyValue?.(name)?.trim()
		if (value) {
			out[name] = value
		}
	}
	return out
}

/** The only stylesheet the window gets; Vue scoped styles do not reach another document. */
export const PIP_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
	background: var(--color-main-background, #1c1c1c);
	color: var(--color-main-text, #fff);
	font-family: var(--font-face, system-ui, sans-serif);
	font-size: var(--default-font-size, 15px);
}
.commons-pip { display: flex; flex-direction: column; height: 100%; padding: 6px; gap: 6px; }
.commons-pip__grid { flex: 1 1 auto; min-height: 0; display: grid; gap: 6px; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: minmax(0, 1fr); }
.commons-pip__grid[data-count="1"] { grid-template-columns: minmax(0, 1fr); }
.commons-pip__content { display: contents; }
.commons-pip__empty { grid-column: 1 / -1; align-self: center; text-align: center; color: var(--color-text-maxcontrast, #aaa); }
.commons-pip__tile { position: relative; overflow: hidden; border-radius: var(--border-radius-large, 12px); background: var(--color-background-dark, #2b2b2b); outline: 3px solid transparent; outline-offset: -3px; transition: outline-color 150ms ease; }
.commons-pip__tile[data-speaking="true"] { outline-color: var(--color-success, #2d7b41); }
.commons-pip__video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.commons-pip__avatar { position: absolute; inset: 0; margin: auto; width: 48px; height: 48px; max-width: 60%; aspect-ratio: 1; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 600; color: #fff; background: var(--commons-pip-avatar, #5b6b7a); }
.commons-pip__label { position: absolute; inset-inline: 0; bottom: 0; display: flex; align-items: center; gap: 4px; padding: 2px 6px; font-size: 12px; background: rgba(0, 0, 0, .55); color: #fff; }
.commons-pip__name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.commons-pip__icon { flex: 0 0 auto; width: 14px; height: 14px; fill: currentColor; }
.commons-pip__more { grid-column: 1 / -1; text-align: center; padding: 2px 6px; border-radius: var(--border-radius-element, 8px); background: var(--color-background-dark, #2b2b2b); color: var(--color-text-maxcontrast, #ccc); font-weight: 600; }
.commons-pip__controls { flex: 0 0 auto; display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
.commons-pip__button { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 4px 10px; border: 0; border-radius: var(--border-radius-element, 8px); font: inherit; cursor: pointer; color: var(--color-main-text, #fff); background: var(--color-primary-light, #333); }
.commons-pip__button:hover { background: var(--color-background-hover, #444); }
.commons-pip__button:disabled { opacity: .55; cursor: not-allowed; }
.commons-pip__button--danger { background: var(--color-error, #c0392b); color: #fff; }
.commons-pip__button:focus-visible { outline: 2px solid var(--color-primary-element, #4a90d9); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .commons-pip__tile { transition: none; } }
`

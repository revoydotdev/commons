<!--
  - SPDX-FileCopyrightText: 2026 Commons
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<div
		class="commons-sidebar-resizer"
		role="separator"
		aria-orientation="vertical"
		:aria-label="t('spreed', 'Resize sidebar')"
		:aria-valuenow="width"
		:aria-valuemin="minWidth"
		:aria-valuemax="maxWidth"
		:title="t('spreed', 'Drag to resize. Double-click to reset.')"
		tabindex="0"
		@pointerdown="onPointerDown"
		@pointermove="onPointerMove"
		@pointerup="onPointerEnd"
		@pointercancel="onPointerEnd"
		@dblclick="reset"
		@keydown="onKeydown" />
</template>

<script>
import { t } from '@nextcloud/l10n'
import {
	clampSidebarWidth,
	nextSidebarWidth,
	SIDEBAR_DEFAULT_WIDTH,
	SIDEBAR_MIN_WIDTH,
	sidebarMaxWidth,
	writeSidebarWidth,
} from '../utils/sidebarWidth.js'

/**
 * The sidebar sits on the right edge, so its width is the distance from the pointer to the right edge.
 * Every change is clamped and saved per browser. The parent only receives the new width.
 */
export default {
	name: 'SidebarResizeHandle',

	props: {
		width: {
			type: Number,
			required: true,
		},
	},

	emits: ['resize'],

	data() {
		return {
			dragging: false,
			viewportWidth: window.innerWidth,
		}
	},

	computed: {
		minWidth() {
			return SIDEBAR_MIN_WIDTH
		},

		maxWidth() {
			return sidebarMaxWidth(this.viewportWidth)
		},
	},

	mounted() {
		window.addEventListener('resize', this.onWindowResize)
	},

	beforeUnmount() {
		window.removeEventListener('resize', this.onWindowResize)
	},

	methods: {
		t,

		onWindowResize() {
			this.viewportWidth = window.innerWidth
		},

		apply(requested) {
			const width = clampSidebarWidth(requested, window.innerWidth)
			writeSidebarWidth(window.localStorage, width)
			this.$emit('resize', width)
		},

		onPointerDown(event) {
			this.dragging = true
			event.currentTarget.setPointerCapture?.(event.pointerId)
			event.preventDefault()
		},

		onPointerMove(event) {
			if (this.dragging) {
				this.apply(window.innerWidth - event.clientX)
			}
		},

		onPointerEnd() {
			this.dragging = false
		},

		reset() {
			this.apply(SIDEBAR_DEFAULT_WIDTH)
		},

		onKeydown(event) {
			const next = nextSidebarWidth(this.width, event.key, event.shiftKey, window.innerWidth)
			if (next === null) {
				return
			}
			event.preventDefault()
			this.apply(next)
		},
	},
}
</script>

<style lang="scss" scoped>
.commons-sidebar-resizer {
	position: absolute;
	top: 0;
	bottom: 0;
	left: -4px;
	z-index: 5;
	width: 8px;
	cursor: col-resize;
	touch-action: none;

	&:hover,
	&:focus-visible {
		background: var(--color-primary-element-light);
	}

	&:focus-visible {
		outline: 2px solid var(--color-primary-element);
		outline-offset: -2px;
	}
}
</style>

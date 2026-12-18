<!--
  - SPDX-FileCopyrightText: 2026 Commons
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<!-- Commons 0080: the divide under a sidebar section. Dragging it (or the arrow keys) sets the height of the
		section above, the way SidebarResizeHandle sets the sidebar's width. Without a sized section above it is a
		plain divide. -->
	<div
		v-if="enabled"
		class="commons-section-resizer commons-section-resizer--enabled"
		:class="{ 'commons-section-resizer--dragging': dragging }"
		role="separator"
		aria-orientation="horizontal"
		:aria-label="label"
		:aria-valuenow="height"
		:aria-valuemin="minHeight"
		:aria-valuemax="Number.isFinite(max) ? max : undefined"
		:title="t('spreed', 'Drag to resize. Double-click to reset.')"
		tabindex="0"
		@pointerdown="onPointerDown"
		@pointermove="onPointerMove"
		@pointerup="onPointerEnd"
		@pointercancel="onPointerEnd"
		@dblclick="$emit('resize', clamp(defaultHeight))"
		@keydown="onKeydown">
		<span class="commons-section-resizer__grip" aria-hidden="true" />
	</div>
	<div v-else class="commons-section-resizer" role="separator" aria-orientation="horizontal" />
</template>

<script>
import { t } from '@nextcloud/l10n'
import { clampSectionHeight, nextSectionHeight, SECTION_HEIGHT_DEFAULT, SECTION_HEIGHT_MIN } from '../utils/chatSections.js'

export default {
	name: 'CommonsSectionResizer',

	props: {
		enabled: {
			type: Boolean,
			default: false,
		},

		// Current height of the section above
		height: {
			type: Number,
			default: SECTION_HEIGHT_DEFAULT,
		},

		max: {
			type: Number,
			default: Number.POSITIVE_INFINITY,
		},

		label: {
			type: String,
			default: '',
		},
	},

	emits: ['resize'],

	data() {
		return {
			dragging: false,
			startY: 0,
			startHeight: 0,
			minHeight: SECTION_HEIGHT_MIN,
			defaultHeight: SECTION_HEIGHT_DEFAULT,
		}
	},

	methods: {
		t,

		clamp(value) {
			return clampSectionHeight(value, this.max)
		},

		onPointerDown(event) {
			this.dragging = true
			this.startY = event.clientY
			this.startHeight = this.height
			event.currentTarget.setPointerCapture?.(event.pointerId)
			event.preventDefault()
		},

		onPointerMove(event) {
			if (this.dragging) {
				this.$emit('resize', this.clamp(this.startHeight + event.clientY - this.startY))
			}
		},

		onPointerEnd() {
			this.dragging = false
		},

		onKeydown(event) {
			const next = nextSectionHeight(this.height, event.key, event.shiftKey, this.max)
			if (next === null) {
				return
			}
			event.preventDefault()
			this.$emit('resize', next)
		},
	},
}
</script>

<style lang="scss" scoped>
// The divide between two sections: a plain 1 px rule (the thick purple rule of 0078 was removed on 2026-12-09).
// When it resizes, a taller invisible grab area sits over it and a grip shows on hover or focus.
.commons-section-resizer {
	position: relative;
	flex: 0 0 auto;
	height: 1px;
	background: var(--color-border);
	z-index: 1;

	&--enabled {
		cursor: row-resize;
		touch-action: none;

		&::before {
			content: '';
			position: absolute;
			inset: -6px 0;
		}

		&:hover,
		&:focus-visible,
		&.commons-section-resizer--dragging {
			background: var(--color-border-dark);

			.commons-section-resizer__grip {
				opacity: 1;
			}
		}

		&:focus-visible {
			outline: 2px solid var(--color-main-text);
			outline-offset: 2px;
		}
	}

	&__grip {
		position: absolute;
		top: -2px;
		left: 50%;
		width: 32px;
		height: 5px;
		transform: translateX(-50%);
		border-radius: 3px;
		background: var(--color-border-dark);
		opacity: 0;
		transition: opacity var(--animation-quick, 100ms);
		pointer-events: none;
	}
}
</style>

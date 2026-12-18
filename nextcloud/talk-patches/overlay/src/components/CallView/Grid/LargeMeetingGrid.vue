<!--
  - SPDX-FileCopyrightText: 2026 Commons
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<div
		ref="root"
		class="large-meeting"
		:class="`large-meeting--${layout.strip}`"
		@dragstart="onTileDragStart"
		@dragover="onTileDragOver"
		@drop="onTileDrop"
		@dragend="onTileDragEnd">
		<!-- Commons 0068: the main tiles, a 2 x 2 (1 x 2 on a narrow call). Chosen by pickMainTiles. -->
		<div class="large-meeting__main" :style="mainStyle">
			<div
				v-for="model in mainModels"
				:key="model.attributes.peerId"
				class="large-meeting__tile large-meeting__tile--main"
				:data-peer-id="model.attributes.peerId"
				draggable="true">
				<VideoVue
					:token="token"
					class="video"
					:model="model"
					:isGrid="true"
					:isStripe="false"
					:showTalkingHighlight="true"
					:showVideoOverlay="true"
					:isPromoted="false"
					:isSelected="false"
					:sharedData="sharedDatas[model.attributes.peerId]" />
			</div>
		</div>

		<!-- The strip: everyone else, scrolling. Only tiles on screen are mounted, so the others get no video. -->
		<div
			ref="strip"
			class="large-meeting__strip"
			:class="{ 'large-meeting__strip--horizontal': !isVertical }"
			@scroll="onStripScroll">
			<div class="large-meeting__strip-inner" :style="stripInnerStyle">
				<div
					v-for="(model, index) in stripModels"
					:key="model.attributes.peerId"
					class="large-meeting__strip-item"
					:data-peer-id="model.attributes.peerId"
					draggable="true"
					:style="stripItemStyle(index)">
					<VideoVue
						v-if="isOnScreen(index)"
						:token="token"
						class="video"
						:model="model"
						:isGrid="true"
						:isStripe="true"
						:showTalkingHighlight="false"
						:showVideoOverlay="true"
						:isPromoted="false"
						:isSelected="false"
						:sharedData="sharedDatas[model.attributes.peerId]"
						@clickVideo="promote(model.attributes.peerId)" />
					<div v-else class="large-meeting__placeholder" />
				</div>
				<!-- Self view, always at the end of the strip; it is not a remote camera, so it is never blocked -->
				<div
					v-if="localMediaModel && localCallParticipantModel"
					class="large-meeting__strip-item"
					:style="stripItemStyle(stripModels.length)">
					<LocalVideo
						class="video"
						isGrid
						:fitVideo="false"
						:token="token"
						:localMediaModel="localMediaModel"
						:localCallParticipantModel="localCallParticipantModel" />
				</div>
			</div>
		</div>
	</div>
</template>

<script>
import LocalVideo from '../shared/LocalVideo.vue'
import VideoVue from '../shared/VideoVue.vue'
import { pickMainTiles, stripTileSize, stripVisibleRange, touchRecency } from '../../../utils/callTiling.js'
// Commons 0069: drag-to-swap order (per viewer)
import { applyTileOrder, swapTiles } from '../../../utils/tileOrder.js'

// Same gap as the grid (--grid-gap)
const GAP = 8

export default {
	name: 'LargeMeetingGrid',

	components: {
		LocalVideo,
		VideoVue,
	},

	props: {
		token: {
			type: String,
			required: true,
		},

		callParticipantModels: {
			type: Array,
			required: true,
		},

		sharedDatas: {
			type: Object,
			required: true,
		},

		localMediaModel: {
			type: Object,
			default: null,
		},

		localCallParticipantModel: {
			type: Object,
			default: null,
		},

		/**
		 * From chooseLayout(): main, mainColumns, mainRows and strip ('right' | 'bottom').
		 */
		layout: {
			type: Object,
			required: true,
		},

		// Commons 0069: the viewer's saved tile order; empty means the default ordering
		commonsTileOrder: {
			type: Array,
			default: () => [],
		},
	},

	emits: ['mainChange', 'reorder'],

	data() {
		return {
			// Recent speakers, most recent first (touchRecency)
			recency: [],
			// Commons 0069: the tile being dragged, while a drag is in progress
			commonsDragPeerId: null,
			// Peers the viewer promoted from the strip, most recent first
			pinned: [],
			mainIds: [],
			rootWidth: 0,
			stripOffset: 0,
			stripViewport: 0,
			resizeObserver: null,
		}
	},

	computed: {
		isVertical() {
			return this.layout.strip === 'right'
		},

		ids() {
			return this.callParticipantModels.map((model) => model.attributes.peerId)
		},

		speakingIds() {
			return this.callParticipantModels
				.filter((model) => model.attributes.speaking)
				.map((model) => model.attributes.peerId)
		},

		modelsById() {
			return new Map(this.callParticipantModels.map((model) => [model.attributes.peerId, model]))
		},

		mainModels() {
			return this.mainIds.map((id) => this.modelsById.get(id)).filter(Boolean)
		},

		// Commons 0070: the strip follows the viewer's saved order, after the main tiles
		stripModels() {
			const byId = new Map(this.callParticipantModels.map((model) => [model.attributes.peerId, model]))
			return applyTileOrder([...byId.keys()], this.commonsTileOrder)
				.filter((id) => !this.mainIds.includes(id))
				.map((id) => byId.get(id))
		},

		tileSize() {
			return stripTileSize(this.rootWidth, this.layout.strip)
		},

		tileExtent() {
			return this.isVertical ? this.tileSize.height : this.tileSize.width
		},

		visibleRange() {
			return stripVisibleRange({
				offset: this.stripOffset,
				viewport: this.stripViewport,
				itemSize: this.tileExtent,
				gap: GAP,
				count: this.stripModels.length,
			})
		},

		mainStyle() {
			return {
				gridTemplateColumns: `repeat(${this.layout.mainColumns}, minmax(0, 1fr))`,
				gridTemplateRows: `repeat(${this.layout.mainRows}, minmax(0, 1fr))`,
				gap: `${GAP}px`,
			}
		},

		stripInnerStyle() {
			const length = (this.stripModels.length + 1) * (this.tileExtent + GAP)
			return this.isVertical
				? { height: `${length}px` }
				: { width: `${length}px` }
		},
	},

	watch: {
		speakingIds(ids) {
			this.recency = touchRecency(this.recency, ids)
		},

		ids() {
			this.updateMain()
		},

		'layout.main': function() {
			this.updateMain()
		},
	},

	created() {
		this.updateMain()
	},

	mounted() {
		this.resizeObserver = new ResizeObserver(() => this.measure())
		this.resizeObserver.observe(this.$refs.root)
		this.measure()
	},

	beforeUnmount() {
		this.resizeObserver?.disconnect()
		this.resizeObserver = null
	},

	methods: {
		// Recomputes the main tiles. Emits only when they change, so CallView does not re-govern on every stat.
		updateMain() {
			const next = pickMainTiles({
				ids: this.ids,
				recency: this.recency,
				current: this.mainIds,
				pinned: this.pinned,
				count: this.layout.main,
			})
			if (next.join('|') !== this.mainIds.join('|')) {
				this.mainIds = next
				this.$emit('mainChange', next)
			}
		},

		// Commons 0069: drag one tile onto another to swap them. The two end up in the main area in
		// their new order, so the normal main/strip split keeps them there.
		tileIdFrom(event) {
			return event.target?.closest?.('[data-peer-id]')?.dataset.peerId ?? null
		},

		onTileDragStart(event) {
			const id = this.tileIdFrom(event)
			if (!id) {
				return
			}
			this.commonsDragPeerId = id
			event.dataTransfer?.setData('text/plain', id)
			if (event.dataTransfer) {
				event.dataTransfer.effectAllowed = 'move'
			}
		},

		onTileDragOver(event) {
			const id = this.tileIdFrom(event)
			if (this.commonsDragPeerId && id && id !== this.commonsDragPeerId) {
				event.preventDefault()
			}
		},

		onTileDrop(event) {
			const from = this.commonsDragPeerId
			const to = this.tileIdFrom(event)
			this.commonsDragPeerId = null
			if (!from || !to || from === to) {
				return
			}
			event.preventDefault()
			const next = swapTiles(this.ids, this.commonsTileOrder, from, to)
			this.pinned = next.slice(0, this.layout.main)
			this.updateMain()
			this.$emit('reorder', next)
		},

		onTileDragEnd() {
			this.commonsDragPeerId = null
		},

		// Clicking a strip tile promotes it into the main area.
		promote(peerId) {
			this.pinned = [peerId, ...this.pinned.filter((id) => id !== peerId)].slice(0, this.layout.main)
			this.updateMain()
		},

		isOnScreen(index) {
			return index >= this.visibleRange.start && index <= this.visibleRange.end
		},

		stripItemStyle(index) {
			const offset = `${index * (this.tileExtent + GAP)}px`
			if (this.isVertical) {
				return { top: offset, left: 0, width: `${this.tileSize.width}px`, height: `${this.tileSize.height}px` }
			}
			return { left: offset, top: 0, width: `${this.tileSize.width}px`, height: `${this.tileSize.height}px` }
		},

		measure() {
			const root = this.$refs.root
			if (!root) {
				return
			}
			this.rootWidth = root.clientWidth
			const strip = this.$refs.strip
			if (strip) {
				this.stripViewport = this.isVertical ? strip.clientHeight : strip.clientWidth
			}
		},

		onStripScroll(event) {
			this.stripOffset = this.isVertical ? event.target.scrollTop : event.target.scrollLeft
		},
	},
}
</script>

<style lang="scss" scoped>
.large-meeting {
	position: relative;
	display: flex;
	width: 100%;
	height: 100%;
	min-width: 0;
	min-height: 0;
	gap: 8px;

	// Right strip: the 2 x 2 takes the rest of the width
	&--right {
		flex-direction: row;
	}

	// Narrow call: the strip runs along the bottom
	&--bottom {
		flex-direction: column;
	}
}

.large-meeting__main {
	display: grid;
	flex: 1 1 auto;
	min-width: 0;
	min-height: 0;
}

.large-meeting__tile {
	position: relative;
	min-width: 0;
	min-height: 0;
	overflow: hidden;
}

// The video element inherits its size from the tile (style the wrapper, not the child)
.large-meeting__tile .video {
	width: 100%;
	height: 100%;
}

.large-meeting__strip {
	position: relative;
	flex: 0 0 auto;
	overflow-y: auto;
	overflow-x: hidden;

	.large-meeting--right > & {
		width: var(--large-meeting-strip-width, 18%);
		min-width: 160px;
		max-width: 288px;
	}

	.large-meeting--bottom > & {
		height: 110px;
		overflow-x: auto;
		overflow-y: hidden;
	}
}

.large-meeting__strip-inner {
	position: relative;
}

.large-meeting__strip-item {
	position: absolute;
	overflow: hidden;
}

.large-meeting__strip-item .video {
	width: 100%;
	height: 100%;
}

.large-meeting__placeholder {
	width: 100%;
	height: 100%;
	border-radius: var(--border-radius-large);
	background-color: var(--color-background-dark);
}
</style>

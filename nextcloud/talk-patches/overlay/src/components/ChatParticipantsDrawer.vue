<!--
  - SPDX-FileCopyrightText: 2026 Commons
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<!-- Commons 0075: always shown; participants, then a clear divide, then the chat search as a raised card above
		the messages. Commons 0078: participants is a Zoom-style collapsible section, collapsed by default, under a
		"Participants" heading (with the in-call count); a small centred "Chat" title sits above the chat search. -->
	<!-- Commons 0079/0080: in the sidebar chat there are three collapsible sections: Participants, Shared items and
		Chat (utils/chatSections.js). They slide open and shut. The lowest open one fills the sidebar; the ones above it
		take a height set by dragging the divide under them. Commons 0083: collapsing the last one leaves the three
		headings at the top of a sidebar that keeps its place and is otherwise empty. -->
	<div class="commons-chat-drawer" :class="{ 'commons-chat-drawer--fill': drawerFills }">
		<!-- Commons 0087: raised-hand queue (in a call, while any hand is up), above the three sections -->
		<CommonsHandQueue :token="token" />
		<div
			class="commons-chat-drawer__panel"
			:class="{ 'commons-chat-drawer__panel--fill': fillsSidebar('people') }"
			role="region"
			:aria-label="t('spreed', 'Participants')">
			<button
				type="button"
				class="commons-chat-drawer__heading"
				:aria-expanded="peopleOpen ? 'true' : 'false'"
				:aria-controls="peopleId"
				@click="togglePeople">
				<IconChevronDown v-if="peopleOpen" :size="20" />
				<IconChevronRight v-else :size="20" />
				<span class="commons-chat-drawer__heading-text">{{ participantsHeading }}</span>
			</button>
			<Transition name="commons-slide">
				<div
					v-if="peopleOpen"
					:id="peopleId"
					class="commons-chat-drawer__people"
					:style="bodyStyle('people')">
					<ParticipantsTab :canSearch="canSearch" :canAdd="canAdd" />
				</div>
			</Transition>
		</div>
		<CommonsSectionResizer
			:enabled="isSized('people')"
			:height="heightOf('people')"
			:max="maxFor('people')"
			:label="t('spreed', 'Resize participants')"
			@resize="resize('people', $event)" />

		<template v-if="showChatTitle">
			<div
				class="commons-chat-drawer__panel"
				:class="{ 'commons-chat-drawer__panel--fill': fillsSidebar('shared') }"
				role="region"
				:aria-label="t('spreed', 'Shared Items')">
				<button
					type="button"
					class="commons-chat-drawer__heading"
					:aria-expanded="sharedOpen ? 'true' : 'false'"
					:aria-controls="sharedId"
					@click="toggleShared">
					<IconChevronDown v-if="sharedOpen" :size="20" />
					<IconChevronRight v-else :size="20" />
					<span class="commons-chat-drawer__heading-text">{{ t('spreed', 'Shared Items') }}</span>
				</button>
				<Transition name="commons-slide">
					<div
						v-if="sharedOpen"
						:id="sharedId"
						class="commons-chat-drawer__shared"
						:style="bodyStyle('shared')">
						<SharedItemsTab :active="sharedOpen" @showThreadsTab="showThreads" />
					</div>
				</Transition>
			</div>
			<CommonsSectionResizer
				:enabled="isSized('shared')"
				:height="heightOf('shared')"
				:max="maxFor('shared')"
				:label="t('spreed', 'Resize shared items')"
				@resize="resize('shared', $event)" />
		</template>

		<h3 v-if="showChatTitle" class="commons-chat-drawer__chat-title">
			<button
				type="button"
				class="commons-chat-drawer__heading commons-chat-drawer__chat-toggle"
				:aria-expanded="chatOpen ? 'true' : 'false'"
				@click="toggleChat">
				<IconChevronDown v-if="chatOpen" :size="20" />
				<IconChevronRight v-else :size="20" />
				<span class="commons-chat-drawer__heading-text">{{ t('spreed', 'Chat') }}</span>
			</button>
		</h3>
		<div
			v-show="chatOpen || !showChatTitle"
			class="commons-chat-drawer__search"
			role="search"
			:aria-label="t('spreed', 'Search chat')">
			<SearchMessagesTab :isActive="searchActive" @close="searchActive = false" />
		</div>
	</div>
</template>

<script>
import { t } from '@nextcloud/l10n'
import IconChevronDown from 'vue-material-design-icons/ChevronDown.vue'
import IconChevronRight from 'vue-material-design-icons/ChevronRight.vue'
import CommonsHandQueue from './CommonsHandQueue.vue'
import CommonsSectionResizer from './CommonsSectionResizer.vue'
import ParticipantsTab from '../components/RightSidebar/Participants/ParticipantsTab.vue'
import SearchMessagesTab from '../components/RightSidebar/SearchMessages/SearchMessagesTab.vue'
import SharedItemsTab from '../components/RightSidebar/SharedItems/SharedItemsTab.vue'
import { setCommonsSectionHeight, toggleCommonsChatSection, useCommonsChatSections } from '../composables/useCommonsChatSections.js'
import { PARTICIPANT } from '../constants.ts'
import { hasTalkFeature } from '../services/CapabilitiesManager.ts'
import { useChatExtrasStore } from '../stores/chatExtras.ts'
import { useSharedItemsStore } from '../stores/sharedItems.ts'
import { CHAT_DRAWER_OPEN_EVENT, CHAT_DRAWER_SECTION_PARTICIPANTS, COMMONS_SHOW_THREADS_EVENT, participantsHeadingCount } from '../utils/chatDrawer.js'
import { clampSectionHeight, fillSection, sectionMaxHeight, sizedSections } from '../utils/chatSections.js'

let drawerSeq = 0

export default {
	name: 'ChatParticipantsDrawer',

	components: {
		IconChevronDown,
		IconChevronRight,
		CommonsHandQueue,
		CommonsSectionResizer,
		ParticipantsTab,
		SearchMessagesTab,
		SharedItemsTab,
	},

	// Commons 0078: the sidebar chat shows a small "Chat" title above the search (it has no Chat tab button).
	inject: {
		showChatTitle: { from: 'chatView:isSidebar', default: false },
	},

	props: {
		token: {
			type: String,
			required: true,
		},

		canSearch: {
			type: Boolean,
			default: false,
		},

		canAdd: {
			type: Boolean,
			default: false,
		},

	},

	setup() {
		return {
			sharedItemsStore: useSharedItemsStore(),
			chatExtrasStore: useChatExtrasStore(),
		}
	},

	data() {
		const seq = ++drawerSeq
		return {
			// Flipped to true to focus the search field (deep links and the header search ask for it).
			searchActive: false,
			// Commons 0078/0079: participants start collapsed, like Zoom's participants panel; the open state is
			// shared with ChatView (useCommonsChatSections) so a collapsed Chat hides the messages and composer.
			sections: useCommonsChatSections(),
			peopleId: `commons-chat-drawer-people-${seq}`,
			sharedId: `commons-chat-drawer-shared-${seq}`,
			// Height of the area the sections share (the chat's column), followed with a ResizeObserver
			available: 0,
		}
	},

	computed: {
		peopleOpen() {
			return this.sections.peopleOpen
		},

		// Shared items is a section of the sidebar chat only (the main chat keeps its sidebar tab)
		sharedOpen() {
			return this.showChatTitle && this.sections.sharedOpen
		},

		// The main chat (outside the sidebar) has no Chat heading and is never collapsed
		chatOpen() {
			return !this.showChatTitle || this.sections.chatOpen
		},

		openState() {
			return { peopleOpen: this.peopleOpen, sharedOpen: this.sharedOpen, chatOpen: this.chatOpen }
		},

		fill() {
			return fillSection(this.openState)
		},

		sized() {
			return sizedSections(this.openState)
		},

		// With the chat collapsed, the drawer itself fills the sidebar and its lowest open section stretches
		drawerFills() {
			return this.showChatTitle && this.fill !== null && this.fill !== 'chat'
		},

		// "Participants (3)" counts the people in the call right now; with nobody in the call there is no
		// number (the all-time attendee count was misleading, see 0075).
		participantsHeading() {
			const count = participantsHeadingCount(this.$store.getters.participantsList(this.token), PARTICIPANT.CALL_FLAG.DISCONNECTED)
			return count > 0
				? t('spreed', 'Participants ({count})', { count })
				: t('spreed', 'Participants')
		},
	},

	watch: {
		// SharedItemsTab only loads while the sidebar's own tab is active; the section loads each time it opens
		sharedOpen: {
			handler(value) {
				if (value && this.token) {
					this.sharedItemsStore.fetchSharedItemsOverview(this.token)
					if (hasTalkFeature(this.token, 'threads')) {
						this.chatExtrasStore.fetchRecentThreadsList(this.token)
					}
				}
			},
			immediate: true,
		},
	},

	mounted() {
		// Commons 0074: deep links and calls ask for the drawer through this event; it is always open now,
		// so the request focuses the chat search.
		window.addEventListener(CHAT_DRAWER_OPEN_EVENT, this.handleOpenRequest)
		const area = this.$el?.parentElement
		if (area && typeof ResizeObserver !== 'undefined') {
			this.areaObserver = new ResizeObserver(() => {
				this.available = area.clientHeight
			})
			this.areaObserver.observe(area)
		}
		this.available = area?.clientHeight ?? 0
	},

	beforeUnmount() {
		window.removeEventListener(CHAT_DRAWER_OPEN_EVENT, this.handleOpenRequest)
		this.areaObserver?.disconnect()
	},

	methods: {
		t,

		isSized(section) {
			return this.sized.includes(section)
		},

		fillsSidebar(section) {
			return this.drawerFills && this.fill === section
		},

		maxFor(section) {
			const others = this.sized
				.filter((s) => s !== section)
				.reduce((sum, s) => sum + this.sections.heights[s], 0)
			return sectionMaxHeight(this.available, others)
		},

		heightOf(section) {
			return clampSectionHeight(this.sections.heights[section], this.maxFor(section))
		},

		bodyStyle(section) {
			return this.isSized(section) ? { height: `${this.heightOf(section)}px` } : undefined
		},

		resize(section, height) {
			setCommonsSectionHeight(section, height)
		},

		togglePeople() {
			// The main chat has no Chat section to fall back on, so its participants toggle is a plain flip
			if (!this.showChatTitle) {
				this.sections.peopleOpen = !this.sections.peopleOpen
				return
			}
			toggleCommonsChatSection('people')
		},

		toggleShared() {
			toggleCommonsChatSection('shared')
		},

		toggleChat() {
			toggleCommonsChatSection('chat')
		},

		showThreads() {
			window.dispatchEvent(new Event(COMMONS_SHOW_THREADS_EVENT))
		},

		handleOpenRequest(event) {
			// "Add participants" and mentions ask for the participants section: expand it.
			if (event?.detail?.section === CHAT_DRAWER_SECTION_PARTICIPANTS) {
				this.sections.peopleOpen = true
				return
			}
			this.sections.chatOpen = true
			this.searchActive = false
			this.$nextTick(() => {
				this.searchActive = true
			})
		},
	},
}
</script>

<style lang="scss" scoped>
.commons-chat-drawer {
	position: relative;
	flex: 0 0 auto;
	// The search results drop over the messages, so the drawer sits above them in the stacking order.
	z-index: 2;

	// Commons 0080: each section is its heading plus a body. A sized body has the height the user dragged its
	// divide to (CommonsSectionResizer, which also draws the 6 px accent divide); the filling one stretches.
	&__panel {
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow: hidden;
		background: var(--color-main-background);

		&--fill {
			flex: 1 1 auto;
		}
	}

	// Commons 0078: the "Participants" heading is the collapse toggle (full width, chevron first).
	&__heading {
		display: flex;
		align-items: center;
		gap: 4px;
		width: 100%;
		min-height: var(--default-clickable-area);
		margin: 0;
		padding: 0 8px;
		border: none;
		border-radius: 0;
		background: transparent;
		color: var(--color-main-text);
		font-weight: bold;
		text-align: start;
		cursor: pointer;

		&:hover {
			background: var(--color-background-hover);
		}

		&:focus-visible {
			outline: 2px solid var(--color-main-text);
			outline-offset: -2px;
		}
	}

	&__heading-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	// Commons 0078: replaces the sidebar's Chat tab button. Commons 0079: the Chat section's collapse toggle.
	// 2026-12-09: a full-width, left-aligned, bold heading like Participants and Shared Items (was small and centred).
	&__chat-title {
		margin: 0;
		font-size: inherit;
		line-height: inherit;
	}

	// Commons 0079/0080: the chat is collapsed, so the drawer fills the sidebar and its lowest open section
	// stretches; collapsed headings below it sit at the bottom.
	&--fill {
		flex: 1 1 auto;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	&__people,
	&__shared {
		flex: 0 0 auto;
		min-height: 0;
		overflow: auto;
		padding: 4px 8px 8px;

		.commons-chat-drawer__panel--fill > & {
			flex: 1 1 auto;
		}
	}

	&__shared {
		// SharedItemsTab is laid out for a full sidebar tab; here it scrolls inside the section
		:deep(.shared-items-tab) {
			height: auto;
			min-height: 0;
		}
	}

	// The chat search is a raised card just below the divide, on top of the messages. It keeps its own row so it
	// never covers a message or the pinned message; only its results drop down over the chat.
	&__search {
		position: relative;
		margin: 8px 8px 4px;
		padding: 4px 6px 0;
		border: 1px solid var(--color-border);
		border-radius: var(--border-radius-large);
		background: var(--color-main-background);
		box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25);

		:deep(.search-messages-tab) {
			height: auto;
		}

		// Results drop down from the card, over the messages, only when there are any.
		:deep(.search-results) {
			position: absolute;
			inset-inline: -1px;
			top: calc(100% - 4px);
			height: auto;
			max-height: 50vh;
			overflow-y: auto;
			background: var(--color-main-background);
			border-radius: 0 0 var(--border-radius-large) var(--border-radius-large);
		}

		:deep(.search-results:has(> *)) {
			border: 1px solid var(--color-border);
			border-top: none;
			box-shadow: 0 8px 12px rgba(0, 0, 0, 0.25);
			padding-bottom: 4px;
		}
	}
}

// Commons 0080: sections slide open and shut
.commons-slide-enter-active,
.commons-slide-leave-active {
	overflow: hidden;
	transition: height 180ms ease, opacity 180ms ease, padding 180ms ease;
}

.commons-slide-enter-from,
.commons-slide-leave-to {
	height: 0 !important;
	padding-block: 0 !important;
	opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
	.commons-slide-enter-active,
	.commons-slide-leave-active {
		transition: none;
	}
}
</style>

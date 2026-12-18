<!--
  - SPDX-FileCopyrightText: 2026 Commons
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<!-- Commons 0079: Zoom-style private messages. "To: Everyone" is pressed by default; un-pressing it asks who to
		message. A private message goes to the 1:1 conversation with that member; messages to and from this room's
		members show here as "Privately to/from X". See src/utils/privateChat.js. -->
	<div class="commons-private-chat" :class="{ 'commons-private-chat--sidebar': inSidebar }">
		<!-- Commons 0080: grouped by person, each person in their own colour (privateChatColor) -->
		<section
			v-if="state.items.length"
			class="commons-private-chat__log"
			:aria-label="t('spreed', 'Private messages')">
			<ul ref="log" aria-live="polite">
				<li
					v-for="group in groups"
					:key="group.key"
					class="commons-private-chat__group"
					:style="{ '--commons-pm-color': colorOf(group.userId) }">
					<div class="commons-private-chat__group-head">
						<span class="commons-private-chat__tag">
							<IconLockOutline :size="14" />
							{{ t('spreed', 'Privately with {name}', { name: group.displayName }) }}
						</span>
						<NcButton
							v-if="state.target?.userId !== group.userId"
							variant="tertiary"
							size="small"
							@click="choose(group)">
							{{ t('spreed', 'Reply privately') }}
						</NcButton>
					</div>
					<div
						v-for="item in group.items"
						:key="item.key"
						class="commons-private-chat__item"
						:class="'commons-private-chat__item--' + item.direction">
						<div class="commons-private-chat__meta">
							<span class="commons-private-chat__who">
								{{ item.direction === 'to'
									? t('spreed', 'You, privately to {name}', { name: item.displayName })
									: t('spreed', '{name}, privately to you', { name: item.displayName }) }}
							</span>
							<span class="commons-private-chat__time">{{ timeOf(item.timestamp) }}</span>
						</div>
						<p class="commons-private-chat__text">
							{{ item.text }}
						</p>
					</div>
				</li>
			</ul>
		</section>

		<div class="commons-private-chat__to" role="group" :aria-label="t('spreed', 'Send to')">
			<span class="commons-private-chat__to-label">{{ t('spreed', 'To:') }}</span>

			<!-- Commons 0080: the recipient picker is a pop-up over the sidebar, opening upward from the right edge of
				this row (not a dialog in the middle of the screen) -->
			<div
				v-if="pickerOpen"
				ref="picker"
				class="commons-private-chat__picker"
				role="dialog"
				:aria-label="t('spreed', 'Send a private message to')"
				@keydown.esc.stop.prevent="closePicker">
				<div class="commons-private-chat__picker-head">
					<span class="commons-private-chat__picker-title">{{ t('spreed', 'Send a private message to') }}</span>
					<NcButton
						variant="tertiary"
						size="small"
						:aria-label="t('spreed', 'Close')"
						:title="t('spreed', 'Close')"
						@click="closePicker">
						<template #icon>
							<IconClose :size="16" />
						</template>
					</NcButton>
				</div>
				<NcTextField
					ref="pickerSearch"
					v-model="query"
					class="commons-private-chat__search"
					:label="t('spreed', 'Search participants')"
					type="search" />
				<ul class="commons-private-chat__people">
					<li v-for="person in filteredRecipients" :key="person.userId">
						<button type="button" class="commons-private-chat__person" @click="choose(person)">
							<NcAvatar :user="person.userId" :displayName="person.displayName" :size="28" disableMenu hideStatus />
							<span class="commons-private-chat__person-name">{{ person.displayName }}</span>
						</button>
					</li>
				</ul>
				<p v-if="!filteredRecipients.length" class="commons-private-chat__empty">
					{{ callRecipients.length
						? t('spreed', 'No one matches your search')
						: t('spreed', 'No one else is in the call') }}
				</p>
			</div>
			<NcButton
				size="small"
				:variant="state.target ? 'secondary' : 'primary'"
				:pressed="!state.target"
				@update:pressed="onEveryonePressed">
				{{ t('spreed', 'Everyone') }}
			</NcButton>
			<span
				v-if="state.target"
				class="commons-private-chat__chip"
				:style="{ '--commons-pm-color': colorOf(state.target.userId) }">
				<IconLockOutline :size="16" />
				<span class="commons-private-chat__chip-name">{{ t('spreed', 'Privately to {name}', { name: state.target.displayName }) }}</span>
				<NcButton
					variant="tertiary-no-background"
					size="small"
					:aria-label="t('spreed', 'Choose someone else')"
					:title="t('spreed', 'Choose someone else')"
					@click="togglePicker">
					<template #icon>
						<IconPencilOutline :size="16" />
					</template>
				</NcButton>
			</span>
		</div>

		<form
			v-if="state.target"
			class="commons-private-chat__composer"
			:style="{ '--commons-pm-color': colorOf(state.target.userId) }"
			@submit.prevent="send">
			<NcTextArea
				ref="composer"
				v-model="draft"
				class="commons-private-chat__input"
				:label="t('spreed', 'Private message to {name}', { name: state.target.displayName })"
				resize="none"
				rows="2"
				@keydown.enter.exact.prevent="send" />
			<NcButton
				type="submit"
				variant="primary"
				:disabled="!draft.trim() || sending"
				:aria-label="t('spreed', 'Send privately')"
				:title="t('spreed', 'Send privately')">
				<template #icon>
					<IconSend :size="20" />
				</template>
			</NcButton>
		</form>

	</div>
</template>

<script>
import { showError } from '@nextcloud/dialogs'
import { subscribe, unsubscribe } from '@nextcloud/event-bus'
import { t } from '@nextcloud/l10n'
import NcAvatar from '@nextcloud/vue/components/NcAvatar'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcTextArea from '@nextcloud/vue/components/NcTextArea'
import NcTextField from '@nextcloud/vue/components/NcTextField'
import IconClose from 'vue-material-design-icons/Close.vue'
import IconLockOutline from 'vue-material-design-icons/LockOutline.vue'
import IconPencilOutline from 'vue-material-design-icons/PencilOutline.vue'
import IconSend from 'vue-material-design-icons/Send.vue'
import { openCommonsChatSection } from '../composables/useCommonsChatSections.js'
import { addPrivateChatItem, privateChatColor, privateChatState, setPrivateTarget } from '../composables/useCommonsPrivateChat.js'
import { PARTICIPANT } from '../constants.ts'
import { postNewMessage } from '../services/messagesService.ts'
import { useActorStore } from '../stores/actor.ts'
import { filterRecipients, groupPrivateItems, inCallRecipients, incomingPrivateMessage, ONE_TO_ONE_TYPE, plainMessageText, privateRecipients } from '../utils/privateChat.js'

export default {
	name: 'CommonsPrivateChat',

	components: {
		IconClose,
		IconLockOutline,
		IconPencilOutline,
		IconSend,
		NcAvatar,
		NcButton,
		NcTextArea,
		NcTextField,
	},

	// Commons 0083: the To: row lines up with the composer, whose inset is narrower in the sidebar
	inject: {
		inSidebar: { from: 'chatView:isSidebar', default: false },
	},

	props: {
		token: {
			type: String,
			required: true,
		},
	},

	setup() {
		return {
			actorStore: useActorStore(),
		}
	},

	data() {
		return {
			draft: '',
			sending: false,
			pickerOpen: false,
			query: '',
		}
	},

	computed: {
		state() {
			return privateChatState(this.token)
		},

		selfUserId() {
			return this.actorStore.userId
		},

		participants() {
			return this.$store.getters.participantsList(this.token)
		},

		recipients() {
			return privateRecipients(this.participants, this.selfUserId, PARTICIPANT.CALL_FLAG.DISCONNECTED)
		},

		groups() {
			return groupPrivateItems(this.state.items)
		},

		// The picker lists only the people in the call right now (incoming messages still show from any member)
		callRecipients() {
			return inCallRecipients(this.recipients)
		},

		filteredRecipients() {
			return filterRecipients(this.callRecipients, this.query)
		},

		roomUserIds() {
			return new Set(this.recipients.map((r) => r.userId))
		},

		// The last message of every 1:1 conversation, as "token:id" (changes when one arrives)
		oneToOneSignature() {
			return this.$store.getters.conversationsList
				.filter((c) => c.type === ONE_TO_ONE_TYPE)
				.map((c) => `${c.token}:${c.lastMessage?.id ?? ''}`)
				.join('|')
		},
	},

	watch: {
		oneToOneSignature: {
			immediate: true,
			handler() {
				this.collectIncoming()
			},
		},

		roomUserIds() {
			this.collectIncoming()
		},

		'state.items.length'() {
			this.$nextTick(() => {
				const log = this.$refs.log
				if (log) {
					log.scrollTop = log.scrollHeight
				}
			})
		},

		'state.target'(target) {
			if (target) {
				openCommonsChatSection('chat')
				this.$nextTick(() => this.$refs.composer?.focus?.())
			}
		},

		token: {
			immediate: true,
			handler(token, oldToken) {
				if (oldToken) {
					privateChatState(oldToken).enabled = false
				}
				privateChatState(token).enabled = true
			},
		},
	},

	mounted() {
		// A Nextcloud notification for a chat message arrives at once (notify_push); refresh that conversation
		// so a private message shows without waiting for the 30 s conversation list refresh.
		subscribe('notifications:notification:received', this.onNotification)
	},

	beforeUnmount() {
		unsubscribe('notifications:notification:received', this.onNotification)
		document.removeEventListener('pointerdown', this.onPointerDown, true)
		privateChatState(this.token).enabled = false
	},

	methods: {
		t,

		timeOf(timestamp) {
			return new Date(timestamp * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
		},

		collectIncoming() {
			if (!this.selfUserId) {
				return
			}
			const context = { selfUserId: this.selfUserId, since: this.state.since, roomUserIds: this.roomUserIds }
			for (const conversation of this.$store.getters.conversationsList) {
				const item = incomingPrivateMessage(conversation, context)
				if (item) {
					addPrivateChatItem(this.token, item)
				}
			}
		},

		onNotification(event) {
			const notification = event?.notification
			if (notification?.app !== 'spreed' || notification.objectType !== 'chat' || !notification.objectId) {
				return
			}
			const token = String(notification.objectId).split('/')[0]
			const conversation = this.$store.getters.conversation(token)
			if (conversation && conversation.type !== ONE_TO_ONE_TYPE) {
				return
			}
			this.$store.dispatch('fetchConversation', { token }).catch(() => {})
		},

		onEveryonePressed(pressed) {
			if (pressed) {
				setPrivateTarget(this.token, null)
				this.closePicker()
			} else {
				this.togglePicker()
			}
		},

		colorOf(userId) {
			return privateChatColor(this.token, userId)
		},

		togglePicker() {
			if (this.pickerOpen) {
				this.closePicker()
			} else {
				this.openPicker()
			}
		},

		openPicker() {
			this.query = ''
			this.pickerOpen = true
			document.addEventListener('pointerdown', this.onPointerDown, true)
			this.$nextTick(() => this.$refs.pickerSearch?.focus?.())
		},

		closePicker() {
			this.pickerOpen = false
			document.removeEventListener('pointerdown', this.onPointerDown, true)
		},

		// Clicks outside the pop-up close it; the To: row's own buttons toggle it themselves
		onPointerDown(event) {
			const target = event.target
			if (target instanceof Element && target.closest('.commons-private-chat__picker, .commons-private-chat__to')) {
				return
			}
			this.closePicker()
		},

		choose(person) {
			setPrivateTarget(this.token, { userId: person.userId, displayName: person.displayName })
			this.closePicker()
		},

		async send() {
			const target = this.state.target
			const message = this.draft.trim()
			if (!target || !message || this.sending) {
				return
			}
			this.sending = true
			try {
				const conversation = await this.$store.dispatch('createOneToOneConversation', target.userId)
				if (!conversation?.token) {
					throw new Error('no one-to-one conversation')
				}
				const response = await postNewMessage({ token: conversation.token, message })
				const posted = response?.data?.ocs?.data
				addPrivateChatItem(this.token, {
					key: `${conversation.token}:${posted?.id ?? Date.now()}`,
					direction: 'to',
					userId: target.userId,
					displayName: target.displayName,
					text: posted ? plainMessageText(posted.message, posted.messageParameters) : message,
					timestamp: posted?.timestamp ?? Math.floor(Date.now() / 1000),
					token: conversation.token,
				})
				this.draft = ''
			} catch (error) {
				console.error('Commons private message failed', error)
				showError(t('spreed', 'The private message to {name} could not be sent', { name: target.displayName }))
			} finally {
				this.sending = false
			}
		},
	},
}
</script>

<style lang="scss" scoped>
@use '../assets/variables.scss' as *;

.commons-private-chat {
	flex: 0 0 auto;
	padding: 0 8px;

	&__log {
		margin-top: 4px;

		ul {
			display: flex;
			flex-direction: column;
			gap: 6px;
			max-height: 25vh;
			overflow-y: auto;
		}
	}

	// Commons 0080: one group per person, edged and tinted in their colour
	&__group {
		padding: 4px 8px 6px;
		border: 1px solid var(--color-border);
		border-inline-start: 4px solid var(--commons-pm-color);
		border-radius: var(--border-radius-large);
		background: color-mix(in srgb, var(--commons-pm-color) 8%, var(--color-main-background));
	}

	&__group-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	&__item {
		padding: 2px 0;

		& + & {
			border-top: 1px solid var(--color-border);
		}
	}

	&__meta {
		display: flex;
		justify-content: space-between;
		gap: 8px;
	}

	&__tag {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		padding: 1px 8px;
		border-radius: var(--border-radius-pill);
		background: var(--commons-pm-color);
		color: #fff;
		font-size: var(--font-size-small, 13px);
		font-weight: bold;
	}

	&__who {
		font-size: var(--font-size-small, 13px);
		font-weight: bold;
		color: var(--color-text-maxcontrast);
	}

	&__time {
		color: var(--color-text-maxcontrast);
		font-size: var(--font-size-small, 13px);
	}

	&__text {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	// Commons 0083: the To: row uses the composer's columns (NewMessage: the "+" menu, a grid-baseline gap, then the
	// message box, capped and centred like the form), so "To:" sits over the "+" and the left edge of Everyone (or the
	// recipient chip) is the left edge of the message box.
	&__to {
		position: relative;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		column-gap: var(--default-grid-baseline);
		row-gap: 6px;
		max-width: $messages-input-max-width;
		margin-inline: auto;
		padding: 6px 0 2px;
	}

	// The composer's wrapper is inset by one grid baseline in the sidebar (wrapper--narrow), two elsewhere; this
	// component is inset by two
	&--sidebar &__to {
		margin-inline-start: calc(-1 * var(--default-grid-baseline));
	}

	&__to-label {
		flex: 0 0 var(--default-clickable-area);
		text-align: center;
		color: var(--color-text-maxcontrast);
	}

	&__chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		padding-inline: 8px 0;
		border-radius: var(--border-radius-pill);
		background: var(--commons-pm-color);
		color: #fff;
		font-weight: bold;

		:deep(.button-vue) {
			color: #fff;
		}
	}

	&__chip-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	&__composer {
		display: flex;
		align-items: flex-end;
		gap: 6px;
		padding: 4px 0 8px 8px;
		border-inline-start: 4px solid var(--commons-pm-color);
	}

	// Commons 0080: the recipient picker, a pop-up anchored to the right edge of the To: row, opening upward
	// over the sidebar's chat (never wider than the sidebar)
	&__picker {
		position: absolute;
		bottom: calc(100% + 4px);
		inset-inline-end: 0;
		z-index: 30;
		display: flex;
		flex-direction: column;
		width: min(100%, 340px);
		max-height: min(420px, 60vh);
		padding: 8px;
		border: 1px solid var(--color-border);
		border-radius: var(--border-radius-large);
		background: var(--color-main-background);
		box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
	}

	&__picker-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-inline-start: 4px;
	}

	&__picker-title {
		font-weight: bold;
	}

	&__input {
		flex: 1 1 auto;
	}

	&__people {
		flex: 1 1 auto;
		min-height: 0;
		margin-top: 8px;
		overflow-y: auto;
	}

	&__person {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: var(--default-clickable-area);
		padding: 4px 8px;
		border: none;
		border-radius: var(--border-radius-large);
		background: transparent;
		text-align: start;
		cursor: pointer;

		&:hover,
		&:focus-visible {
			background: var(--color-background-hover);
		}
	}

	&__person-name {
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}


	&__empty {
		padding: 8px;
		color: var(--color-text-maxcontrast);
	}
}
</style>

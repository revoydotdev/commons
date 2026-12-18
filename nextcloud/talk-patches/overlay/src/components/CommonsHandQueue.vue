<!--
  - Commons 0087: Zoom-style raised-hand queue, pinned at the top of the call sidebar above the
  - Participants / Shared items / Chat sections, so it is visible whichever of them is open.
  - First raised, first in line. Moderators can lower one hand or all; anyone can lower their own.
-->

<template>
	<section
		v-if="queue.length"
		class="commons-hand-queue"
		:aria-label="t('spreed', 'Raised hands')">
		<div class="commons-hand-queue__header">
			<IconHandBackLeft :size="18" class="commons-hand-queue__icon" />
			<span class="commons-hand-queue__title">
				{{ n('spreed', '%n raised hand', '%n raised hands', queue.length) }}
			</span>
			<NcButton
				v-if="canModerate && queue.length > 1"
				variant="tertiary"
				size="small"
				@click="lowerAll">
				{{ t('spreed', 'Lower all') }}
			</NcButton>
		</div>
		<ol class="commons-hand-queue__list" aria-live="polite">
			<li
				v-for="entry in queue"
				:key="entry.key"
				class="commons-hand-queue__item"
				:class="{ 'commons-hand-queue__item--self': entry.isSelf }">
				<span class="commons-hand-queue__position">{{ entry.position }}</span>
				<span class="commons-hand-queue__name" :title="nameOf(entry)">
					{{ nameOf(entry) }}<template v-if="entry.isSelf"> {{ t('spreed', '(you)') }}</template>
				</span>
				<span class="commons-hand-queue__time">{{ waitingOf(entry) }}</span>
				<NcButton
					v-if="entry.isSelf || canModerate"
					variant="tertiary"
					size="small"
					:aria-label="entry.isSelf ? t('spreed', 'Lower your hand') : t('spreed', 'Lower hand of {name}', { name: nameOf(entry) })"
					@click="lower(entry)">
					{{ t('spreed', 'Lower') }}
				</NcButton>
			</li>
		</ol>
	</section>
</template>

<script>
import { n, t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import IconHandBackLeft from 'vue-material-design-icons/HandBackLeft.vue'
import { useActorStore } from '../stores/actor.ts'
import { buildHandQueue, isModeratorType, minutesWaiting } from '../utils/handQueue.js'
import { localCallParticipantModel, localMediaModel } from '../utils/webrtc/index.js'

export default {
	name: 'CommonsHandQueue',

	components: {
		IconHandBackLeft,
		NcButton,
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
			now: Date.now(),
		}
	},

	computed: {
		queue() {
			if (!this.$store.getters.isInCall(this.token)) {
				return []
			}
			return buildHandQueue(
				this.$store.getters.participantRaisedHandList,
				this.$store.getters.participantsList(this.token),
				this.actorStore.sessionId,
			)
		},

		canModerate() {
			return isModeratorType(this.$store.getters.conversation(this.token)?.participantType)
		},
	},

	mounted() {
		this.tick = setInterval(() => {
			this.now = Date.now()
		}, 30000)
	},

	beforeUnmount() {
		clearInterval(this.tick)
	},

	methods: {
		n,
		t,

		nameOf(entry) {
			return entry.displayName || t('spreed', 'Guest')
		},

		waitingOf(entry) {
			const minutes = minutesWaiting(entry.timestamp, this.now)
			return minutes < 1 ? t('spreed', 'now') : n('spreed', '%n min', '%n min', minutes)
		},

		lowerOwn() {
			localMediaModel.toggleHandRaised(false)
			this.$store.dispatch('setParticipantHandRaised', {
				sessionId: this.actorStore.sessionId,
				raisedHand: localMediaModel.attributes.raisedHand,
			})
		},

		lower(entry) {
			if (entry.isSelf) {
				this.lowerOwn()
				return
			}
			// The hand leaves the queue when that participant's client confirms (it broadcasts the change).
			// Talk's mobile apps do not know this request, so their hands stay up until they lower them.
			localCallParticipantModel.commonsRequestLowerHands(entry.sessionIds)
		},

		lowerAll() {
			if (this.queue.some((entry) => entry.isSelf)) {
				this.lowerOwn()
			}
			localCallParticipantModel.commonsRequestLowerHands(undefined)
		},
	},
}
</script>

<style lang="scss" scoped>
.commons-hand-queue {
	flex: 0 0 auto;
	padding: 4px 8px 6px;
	border-bottom: 1px solid var(--color-border);
	background: var(--color-primary-element-light);
	color: var(--color-primary-element-light-text);

	&__header {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 34px;
	}

	&__title {
		flex: 1 1 auto;
		font-weight: bold;
	}

	&__list {
		// About five rows, then it scrolls, so a long queue cannot push the chat off screen
		max-height: 180px;
		overflow-y: auto;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	&__item {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 34px;

		&--self {
			font-weight: bold;
		}
	}

	&__position {
		flex: 0 0 auto;
		min-width: 22px;
		height: 22px;
		border-radius: 11px;
		background: var(--color-primary-element);
		color: var(--color-primary-element-text);
		font-size: 12px;
		font-weight: bold;
		line-height: 22px;
		text-align: center;
	}

	&__name {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	&__time {
		flex: 0 0 auto;
		font-size: 12px;
		opacity: .8;
	}
}
</style>

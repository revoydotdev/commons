<!--
  - Commons 0064: "Screen a film". A moderator picks a video from Files; the screening service prepares it
  - once (cached by content, so a second screening is instant) and plays it into this call as a screen
  - share that every viewer receives. This dialog only steers it: closing it does not stop the film.
-->

<template>
	<NcModal
		size="normal"
		:labelId="headerId"
		@close="$emit('close')">
		<div class="commons-screening">
			<h2 :id="headerId" class="nc-dialog-alike-header">
				{{ t('spreed', 'Screen a film') }}
			</h2>

			<NcNoteCard v-if="errorMessage" type="error" class="commons-screening__note">
				{{ errorMessage }}
			</NcNoteCard>

			<!-- 1. Pick -->
			<section v-if="phase === 'pick'" class="commons-screening__step">
				<p class="commons-screening__hint">
					{{ t('spreed', 'Pick a video file from Files. It is prepared once for everyone in the call; this can take a while the first time. The call must already be running.') }}
				</p>
				<NcButton variant="primary" :disabled="busy" @click="pickFile">
					{{ t('spreed', 'Choose a film from Files') }}
				</NcButton>
			</section>

			<!-- 2. Prepare -->
			<section v-else-if="phase === 'preparing'" class="commons-screening__step">
				<p class="commons-screening__file">
					{{ fileName }}
				</p>
				<p>{{ mediaStateText }}</p>
				<NcProgressBar :value="percent" size="medium" />
				<p class="commons-screening__hint">
					{{ percent }}% · {{ etaText }}
				</p>
				<p class="commons-screening__hint">
					{{ t('spreed', 'You can close this window; preparing carries on and the film will be ready when you come back.') }}
				</p>
				<NcButton variant="tertiary" @click="reset">
					{{ t('spreed', 'Choose another file') }}
				</NcButton>
			</section>

			<!-- 3. Ready: preview and start -->
			<section v-else-if="phase === 'ready'" class="commons-screening__step">
				<p class="commons-screening__file">
					{{ fileName || t('spreed', 'Film') }} · {{ clock(media && media.durationSeconds) }}
				</p>
				<p>{{ t('spreed', 'Ready to screen.') }}</p>
				<video
					v-if="showPreview"
					class="commons-screening__preview"
					:src="previewSrc"
					controls
					playsinline
					preload="metadata" />
				<div class="commons-screening__actions">
					<NcButton variant="secondary" @click="showPreview = !showPreview">
						{{ showPreview ? t('spreed', 'Hide preview') : t('spreed', 'Preview') }}
					</NcButton>
					<NcButton variant="primary" :disabled="busy" @click="start">
						{{ t('spreed', 'Start screening') }}
					</NcButton>
				</div>
				<p class="commons-screening__hint">
					{{ t('spreed', 'Everyone in the call sees a 5-second countdown, then the film. The preview plays only on your screen.') }}
				</p>
				<NcButton variant="tertiary" @click="reset">
					{{ t('spreed', 'Choose another file') }}
				</NcButton>
			</section>

			<!-- 4. Live -->
			<section v-else-if="phase === 'live'" class="commons-screening__step">
				<p class="commons-screening__state" :class="'commons-screening__state--' + screening.state" role="status">
					{{ liveStateText }}
				</p>
				<template v-if="isLive">
					<div class="commons-screening__seek">
						<span class="commons-screening__time">{{ clock(displayPosition) }}</span>
						<input
							v-model.number="seekDraft"
							class="commons-screening__slider"
							type="range"
							min="0"
							:max="duration"
							:step="seekStep"
							:aria-label="t('spreed', 'Position in the film')"
							:disabled="busy || screening.state === 'countdown'"
							@input="seeking = true"
							@change="seek">
						<span class="commons-screening__time">{{ clock(duration) }}</span>
					</div>
					<LevelMeter :left="level.left" :right="level.right" />
					<div class="commons-screening__actions">
						<NcButton
							v-if="screening.state === 'paused'"
							variant="primary"
							:disabled="busy"
							@click="control('resume')">
							{{ t('spreed', 'Resume') }}
						</NcButton>
						<NcButton
							v-else
							variant="secondary"
							:disabled="busy || screening.state !== 'playing'"
							@click="control('pause')">
							{{ t('spreed', 'Pause') }}
						</NcButton>
						<template v-if="!confirmStop">
							<NcButton variant="error" :disabled="busy" @click="confirmStop = true">
								{{ t('spreed', 'Stop') }}
							</NcButton>
						</template>
						<template v-else>
							<span>{{ t('spreed', 'Stop the film for everyone?') }}</span>
							<NcButton variant="error" :disabled="busy" @click="stop">
								{{ t('spreed', 'Yes, stop') }}
							</NcButton>
							<NcButton variant="tertiary" @click="confirmStop = false">
								{{ t('spreed', 'Keep playing') }}
							</NcButton>
						</template>
					</div>
					<p class="commons-screening__hint">
						{{ t('spreed', 'Seeking jumps to the nearest point at or before where you let go (every {seconds} seconds). Closing this window does not stop the film.', { seconds: seekStep }) }}
					</p>
				</template>
				<template v-else-if="!isActive">
					<NcButton variant="primary" @click="reset">
						{{ t('spreed', 'Screen another film') }}
					</NcButton>
				</template>
			</section>
		</div>
	</NcModal>
</template>

<script>
import { getFilePickerBuilder } from '@nextcloud/dialogs'
import { t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcModal from '@nextcloud/vue/components/NcModal'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import NcProgressBar from '@nextcloud/vue/components/NcProgressBar'
import LevelMeter from './LevelMeter.vue'
import {
	apiError,
	controlScreening,
	createScreening,
	getMedia,
	getScreening,
	listScreenings,
	prepareMedia,
	previewUrl,
} from '../../services/screeningBackendService.js'
import {
	countdownText,
	errorText,
	formatClock,
	formatEta,
	isActiveScreening,
	levelAt,
	LIVE_STATES,
	progressPercent,
	snapSeek,
	STATE_TEXT,
} from '../../utils/screeningBackend.js'

const VIDEO_MIMES = ['video/*', 'video/mp4', 'video/x-matroska', 'video/webm', 'video/quicktime', 'video/x-msvideo', 'video/mpeg', 'video/ogg', 'video/x-m4v']
const COUNTDOWN_SECONDS = 5

export default {
	name: 'ScreeningDialog',

	components: {
		LevelMeter,
		NcButton,
		NcModal,
		NcNoteCard,
		NcProgressBar,
	},

	props: {
		token: {
			type: String,
			required: true,
		},
	},

	emits: ['close'],

	data() {
		return {
			headerId: 'commons-screening-' + Math.random().toString(36).slice(2),
			phase: 'pick',
			busy: false,
			error: null,
			fileName: '',
			mediaId: null,
			media: null,
			screening: null,
			showPreview: false,
			seekDraft: 0,
			seeking: false,
			confirmStop: false,
			level: { left: 0, right: 0 },
			levelsAhead: [],
			polledAt: 0,
			countdownStartedAt: 0,
			now: Date.now(),
			mediaTimer: null,
			screeningTimer: null,
			frame: null,
		}
	},

	computed: {
		errorMessage() {
			return this.error ? t('spreed', errorText(this.error)) : ''
		},

		percent() {
			return progressPercent(this.media?.progress)
		},

		etaText() {
			return t('spreed', formatEta(this.media?.etaSeconds))
		},

		mediaStateText() {
			return t('spreed', STATE_TEXT[this.media?.state] || STATE_TEXT.encoding)
		},

		previewSrc() {
			return this.mediaId ? previewUrl(this.token, this.mediaId) : ''
		},

		duration() {
			return this.screening?.durationSeconds || this.media?.durationSeconds || 0
		},

		seekStep() {
			return this.screening?.seekStepSeconds || 2
		},

		isLive() {
			return Boolean(this.screening && LIVE_STATES.includes(this.screening.state))
		},

		isActive() {
			return Boolean(this.screening && isActiveScreening(this.screening.state))
		},

		displayPosition() {
			return this.seeking ? this.seekDraft : (this.screening?.positionSeconds || 0)
		},

		liveStateText() {
			const state = this.screening?.state
			if (state === 'countdown') {
				const left = COUNTDOWN_SECONDS - (this.now - this.countdownStartedAt) / 1000
				return t('spreed', countdownText(left))
			}
			if (state === 'error' && this.screening.error) {
				return t('spreed', errorText(this.screening.error))
			}
			return t('spreed', STATE_TEXT[state] || '')
		},
	},

	async mounted() {
		this.frame = requestAnimationFrame(this.animate)
		// Reattach to a film that is already playing here (after a reload, or from another moderator).
		try {
			const running = await listScreenings(this.token)
			if (running.length) {
				this.attach(running[0])
			}
		} catch (e) {
			// Not fatal: the admin can still pick a file.
		}
	},

	beforeUnmount() {
		clearInterval(this.mediaTimer)
		clearInterval(this.screeningTimer)
		cancelAnimationFrame(this.frame)
	},

	methods: {
		t,
		clock: formatClock,

		reset() {
			clearInterval(this.mediaTimer)
			clearInterval(this.screeningTimer)
			Object.assign(this, { phase: 'pick', error: null, fileName: '', mediaId: null, media: null, screening: null, showPreview: false, confirmStop: false })
		},

		async pickFile() {
			const picker = getFilePickerBuilder(t('spreed', 'Choose a film'))
				.setMultiSelect(false)
				.setMimeTypeFilter(VIDEO_MIMES)
				.addButton({
					label: t('spreed', 'Screen this film'),
					variant: 'primary',
					callback: (nodes) => this.prepare(nodes[0]),
				})
				.build()
			try {
				await picker.pickNodes()
			} catch (e) {
				// Closed without choosing.
			}
		},

		async prepare(node) {
			const fileId = node?.fileid
			if (!fileId) {
				return
			}
			this.error = null
			this.busy = true
			this.fileName = node.basename || node.displayname || ''
			try {
				this.setMedia(await prepareMedia(this.token, fileId))
			} catch (e) {
				this.error = apiError(e)
			} finally {
				this.busy = false
			}
		},

		setMedia(media) {
			this.media = media
			this.mediaId = media.mediaId
			if (media.state === 'ready') {
				clearInterval(this.mediaTimer)
				this.phase = 'ready'
			} else if (media.state === 'failed') {
				clearInterval(this.mediaTimer)
				this.error = media.error || { code: 'encode_failed' }
				this.phase = 'pick'
			} else {
				this.phase = 'preparing'
				if (!this.mediaTimer) {
					this.mediaTimer = setInterval(this.pollMedia, 2000)
				}
			}
		},

		async pollMedia() {
			try {
				this.setMedia(await getMedia(this.token, this.mediaId))
			} catch (e) {
				this.error = apiError(e)
			}
		},

		async start() {
			this.error = null
			this.busy = true
			this.showPreview = false
			try {
				this.attach(await createScreening(this.token, this.mediaId, COUNTDOWN_SECONDS))
			} catch (e) {
				this.error = apiError(e)
			} finally {
				this.busy = false
			}
		},

		attach(screening) {
			this.phase = 'live'
			this.mediaId = screening.mediaId
			this.setScreening(screening)
			clearInterval(this.screeningTimer)
			this.screeningTimer = setInterval(this.pollScreening, 1000)
		},

		setScreening(screening) {
			const previous = this.screening?.state
			this.screening = screening
			this.levelsAhead = screening.levelsAhead || []
			this.polledAt = Date.now()
			if (screening.state === 'countdown' && previous !== 'countdown') {
				this.countdownStartedAt = Date.now()
			}
			if (!this.seeking) {
				this.seekDraft = screening.positionSeconds || 0
			}
			if (screening.error && screening.state !== 'reconnecting') {
				this.error = screening.error
			} else if (screening.state === 'reconnecting') {
				this.error = null
			}
			// The service joins the call first; the film starts as soon as it is in.
			if (screening.state === 'ready' && previous !== 'ready') {
				this.control('start')
			}
			if (!isActiveScreening(screening.state)) {
				clearInterval(this.screeningTimer)
				this.levelsAhead = []
			}
		},

		async pollScreening() {
			if (!this.screening) {
				return
			}
			try {
				this.setScreening(await getScreening(this.token, this.screening.screeningId))
			} catch (e) {
				this.error = apiError(e)
			}
		},

		async control(action, positionSeconds) {
			this.busy = true
			try {
				this.setScreening(await controlScreening(this.token, this.screening.screeningId, action, positionSeconds))
				this.error = null
			} catch (e) {
				this.error = apiError(e)
			} finally {
				this.busy = false
			}
		},

		async seek() {
			const target = snapSeek(this.seekDraft, this.seekStep, this.duration)
			this.seekDraft = target
			await this.control('seek', target)
			this.seeking = false
		},

		async stop() {
			this.confirmStop = false
			await this.control('stop')
		},

		animate() {
			this.now = Date.now()
			const playing = this.screening?.state === 'playing'
			this.level = playing ? levelAt(this.levelsAhead, this.now - this.polledAt) : { left: 0, right: 0 }
			this.frame = requestAnimationFrame(this.animate)
		},
	},
}
</script>

<style lang="scss" scoped>
.commons-screening {
	display: flex;
	flex-direction: column;
	gap: 12px;
	padding: 16px 24px 24px;

	&__step {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 12px;
	}

	&__file {
		font-weight: bold;
		word-break: break-word;
	}

	&__hint {
		color: var(--color-text-maxcontrast);
	}

	&__state {
		font-size: 20px;
		font-weight: bold;

		&--reconnecting,
		&--error {
			color: var(--color-error-text, var(--color-error));
		}
	}

	&__preview {
		width: 100%;
		max-height: 50vh;
		border-radius: var(--border-radius-large);
		background: #000;
	}

	&__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	&__seek {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
	}

	&__slider {
		flex: 1;
		accent-color: var(--color-primary-element);
	}

	&__time {
		font-variant-numeric: tabular-nums;
		min-width: 4.5em;
		text-align: center;
	}
}
</style>
